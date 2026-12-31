/**
 * Financial Calculation Engine, CSV Parser, Rules Engine, and Reconciliation
 * Pure functions — zero DOM dependencies so calculations are always consistent and testable.
 */

const FinanceEngine = (() => {
  const MONTH_NAMES = [
    "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
    "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
  ];

  function round2(n) {
    return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
  }

  function formatBRL(value) {
    const num = Number(value || 0);
    return num.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  }

  function formatDateBR(iso) {
    if (!iso) return "—";
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
    if (!m) return iso;
    return `${m[3]}/${m[2]}/${m[1]}`;
  }

  function monthIdToLabel(monthId) {
    const m = /^(\d{4})-(\d{2})$/.exec(monthId);
    if (!m) return monthId;
    const idx = parseInt(m[2], 10) - 1;
    return `${MONTH_NAMES[idx] || m[2]} ${m[1]}`;
  }

  function addMonths(monthId, delta) {
    const m = /^(\d{4})-(\d{2})$/.exec(monthId);
    if (!m) return monthId;
    let y = parseInt(m[1], 10);
    let mo = parseInt(m[2], 10) - 1 + delta;
    y += Math.floor(mo / 12);
    mo = ((mo % 12) + 12) % 12;
    return `${y}-${String(mo + 1).padStart(2, "0")}`;
  }

  /**
   * Safely evaluates simple arithmetic expressions like "18,3+55,66+49,99" or "(411,6/10)/2"
   */
  function evalExpression(expr) {
    if (expr === null || expr === undefined) return { ok: false, value: 0 };
    if (typeof expr === "number") return { ok: true, value: round2(expr) };
    const clean = String(expr)
      .trim()
      .replace(/^=/, "")
      .replace(/R\$/gi, "")
      .replace(/\s+/g, "")
      .replace(/,/g, ".");
    if (!clean) return { ok: false, value: 0 };
    // Allow only digits, dots, +, -, *, /, (, )
    if (!/^[0-9.+\-*/()]+$/.test(clean)) {
      return { ok: false, value: 0 };
    }
    try {
      // eslint-disable-next-line no-new-func
      const val = Function(`"use strict"; return (${clean});`)();
      if (typeof val === "number" && isFinite(val)) {
        return { ok: true, value: round2(val) };
      }
    } catch {
      // ignore
    }
    return { ok: false, value: 0 };
  }

  function extractInstallment(title) {
    if (!title) return null;
    const m = /(?:Parcela\s+|-\s+)(\d+)\s*\/\s*(\d+)/i.exec(title);
    if (!m) return null;
    return { current: parseInt(m[1], 10), total: parseInt(m[2], 10) };
  }

  function isUberOr99(title) {
    return /\b(99|uber|99app|99food|uberrides)\b/i.test(title || "") || /99\s*ride|uber/i.test(title || "");
  }

  function applySplitRule(tx, rules) {
    const titleLower = (tx.title || "").toLowerCase();
    for (const rule of rules || []) {
      if (!rule.match) continue;
      if (titleLower.includes(rule.match.toLowerCase())) {
        if (rule.mode === "equal" && rule.personIds && rule.personIds.length > 0) {
          const n = rule.personIds.length;
          const base = Math.floor((tx.amount * 100) / n) / 100;
          let rem = round2(tx.amount - base * n);
          return rule.personIds.map((pid, idx) => {
            const share = idx === 0 ? round2(base + rem) : base;
            return { personId: pid, amount: share };
          });
        }
        if (rule.mode === "fixed_remainder" && rule.shares) {
          const fixed = rule.shares.map(s => ({ personId: s.personId, amount: round2(s.amount) }));
          const fixedSum = fixed.reduce((acc, s) => acc + s.amount, 0);
          const remainder = round2(Math.max(0, tx.amount - fixedSum));
          const result = [];
          if (rule.remainderPersonId && remainder > 0) {
            result.push({ personId: rule.remainderPersonId, amount: remainder });
          }
          return result.concat(fixed);
        }
      }
    }
    return null;
  }

  /**
   * Computes complete, bulletproof financial summary for a given month.
   */
  function computeMonthSummary(db, monthId) {
    const month = db.months[monthId];
    if (!month) return null;

    const owner = db.people.find(p => p.isOwner) || db.people[0];
    const ownerId = owner ? owner.id : "lucas";

    const peopleMap = {};
    for (const p of db.people) {
      peopleMap[p.id] = {
        person: p,
        nubankItems: [],
        nubankItemsTotal: 0,
        nubankDedicatedCards: [],
        nubankDedicatedTotal: 0,
        nubankAdjustments: [],
        nubankAdjustmentsTotal: 0,
        nubankTotal: 0,
        interItems: [],
        interTotal: 0,
        interAdjustmentsTotal: 0,
        grandTotal: 0,
        paymentStatus: "pending",
        paidAmount: 0,
        remainingToReceive: 0
      };
    }

    function ensurePerson(pid) {
      if (!peopleMap[pid]) {
        peopleMap[pid] = {
          person: { id: pid, name: pid, isOwner: false, color: "#64748b", active: true },
          nubankItems: [], nubankItemsTotal: 0,
          nubankDedicatedCards: [], nubankDedicatedTotal: 0,
          nubankAdjustments: [], nubankAdjustmentsTotal: 0,
          nubankTotal: 0,
          interItems: [], interTotal: 0, interAdjustmentsTotal: 0,
          grandTotal: 0, paymentStatus: "pending", paidAmount: 0, remainingToReceive: 0
        };
      }
      return peopleMap[pid];
    }

    // 1. Nubank Transactions
    let nubankCsvActiveTotal = 0;
    let nubankCsvIgnoredTotal = 0;
    let nubankAssignedTxTotal = 0;
    let nubankUberPoolTxTotal = 0;
    let nubankUnassignedTxTotal = 0;
    let nubankUnassignedCount = 0;
    let splitMismatchTxs = [];

    for (const tx of month.nubankTransactions || []) {
      const amt = round2(tx.amount);
      if (tx.status === "ignored") {
        nubankCsvIgnoredTotal = round2(nubankCsvIgnoredTotal + amt);
        continue;
      }
      nubankCsvActiveTotal = round2(nubankCsvActiveTotal + amt);

      const splits = tx.splits || [];
      if (splits.length > 0 && tx.status === "assigned") {
        const sSum = round2(splits.reduce((acc, s) => acc + Number(s.amount || 0), 0));
        nubankAssignedTxTotal = round2(nubankAssignedTxTotal + sSum);
        if (Math.abs(sSum - amt) > 0.05) {
          splitMismatchTxs.push({ tx, splitSum: sSum, diff: round2(sSum - amt) });
        }
        for (const sp of splits) {
          const entry = ensurePerson(sp.personId);
          entry.nubankItems.push({ tx, amount: round2(sp.amount) });
          entry.nubankItemsTotal = round2(entry.nubankItemsTotal + Number(sp.amount || 0));
        }
      } else if (tx.status === "uber_pool") {
        nubankUberPoolTxTotal = round2(nubankUberPoolTxTotal + amt);
      } else {
        nubankUnassignedTxTotal = round2(nubankUnassignedTxTotal + amt);
        nubankUnassignedCount++;
      }
    }

    // 2. Nubank Virtual/Physical Cards Summary
    let nubankCardsTotal = 0;
    let nubankUberPoolCardsTotal = 0;
    for (const card of month.nubankCards || []) {
      const amt = round2(card.amount);
      nubankCardsTotal = round2(nubankCardsTotal + amt);
      if (card.isUberPool) {
        nubankUberPoolCardsTotal = round2(nubankUberPoolCardsTotal + amt);
      }
      if (card.dedicatedPersonId) {
        const entry = ensurePerson(card.dedicatedPersonId);
        entry.nubankDedicatedCards.push(card);
        entry.nubankDedicatedTotal = round2(entry.nubankDedicatedTotal + amt);
      }
    }

    // 3. Inter Entries
    let interTotal = 0;
    for (const ie of month.interEntries || []) {
      const amt = round2(ie.amount);
      interTotal = round2(interTotal + amt);
      for (const sp of ie.splits || []) {
        const entry = ensurePerson(sp.personId);
        entry.interItems.push({ entry: ie, amount: round2(sp.amount) });
        entry.interTotal = round2(entry.interTotal + Number(sp.amount || 0));
      }
    }

    // 4. Manual Person Adjustments
    for (const adj of month.personAdjustments || []) {
      const entry = ensurePerson(adj.personId);
      const amt = round2(adj.amount);
      if (adj.card === "inter") {
        entry.interAdjustmentsTotal = round2(entry.interAdjustmentsTotal + amt);
      } else {
        entry.nubankAdjustments.push(adj);
        entry.nubankAdjustmentsTotal = round2(entry.nubankAdjustmentsTotal + amt);
      }
    }

    // 5. Finalize Per-Person Totals & Payment Status
    let thirdPartyTotal = 0;
    let thirdPartyReceived = 0;
    let thirdPartyPending = 0;
    let nubankAllPeopleSum = 0;

    for (const pid of Object.keys(peopleMap)) {
      const row = peopleMap[pid];
      row.nubankTotal = round2(row.nubankItemsTotal + row.nubankDedicatedTotal + row.nubankAdjustmentsTotal);
      row.interTotal = round2(row.interTotal + row.interAdjustmentsTotal);
      row.grandTotal = round2(row.nubankTotal + row.interTotal);
      nubankAllPeopleSum = round2(nubankAllPeopleSum + row.nubankTotal);

      if (!row.person.isOwner && row.grandTotal > 0) {
        const pay = (month.payments && month.payments[pid]) || { status: "pending" };
        row.paymentStatus = pay.status || "pending";
        row.paymentNote = pay.note || "";
        if (row.paymentStatus === "paid") {
          row.paidAmount = row.grandTotal;
        } else if (row.paymentStatus === "partial") {
          row.paidAmount = round2(Math.min(row.grandTotal, Number(pay.paidAmount || 0)));
        } else {
          row.paidAmount = 0;
        }
        row.remainingToReceive = round2(Math.max(0, row.grandTotal - row.paidAmount));
        thirdPartyTotal = round2(thirdPartyTotal + row.grandTotal);
        thirdPartyReceived = round2(thirdPartyReceived + row.paidAmount);
        thirdPartyPending = round2(thirdPartyPending + row.remainingToReceive);
      }
    }

    // 6. Revenues & Personal Expenses
    const revenuesTotal = round2((month.revenues || []).reduce((acc, r) => acc + Number(r.amount || 0), 0));
    const personalExpensesTotal = round2((month.personalExpenses || []).reduce((acc, e) => acc + Number(e.amount || 0), 0));
    const personalExpensesPaid = round2(
      (month.personalExpenses || []).filter(e => e.paid).reduce((acc, e) => acc + Number(e.amount || 0), 0)
    );

    const ownerSummary = peopleMap[ownerId];
    const ownerNubank = ownerSummary ? ownerSummary.nubankTotal : 0;
    const ownerNubankItems = ownerSummary ? ownerSummary.nubankItemsTotal : 0;
    const ownerNubankUber = ownerSummary ? ownerSummary.nubankDedicatedTotal : 0;
    const ownerInter = ownerSummary ? ownerSummary.interTotal : 0;

    const ownerGrandExpense = round2(ownerNubank + ownerInter + personalExpensesTotal);
    const balance = round2(revenuesTotal - ownerGrandExpense);
    const incomeCommittedPct = revenuesTotal > 0 ? round2((ownerGrandExpense / revenuesTotal) * 100) : 0;

    // 7. Reconciliation Diagnostics
    const uberPoolDiff = round2(nubankUberPoolTxTotal - nubankUberPoolCardsTotal);
    const csvVsCardsDiff = round2(nubankCsvActiveTotal - nubankCardsTotal);

    return {
      monthId,
      month,
      ownerId,
      ownerSummary,
      peopleMap,
      peopleList: Object.values(peopleMap),
      thirdParties: Object.values(peopleMap)
        .filter(p => !p.person.isOwner && p.grandTotal > 0)
        .sort((a, b) => b.grandTotal - a.grandTotal),
      revenuesTotal,
      personalExpensesTotal,
      personalExpensesPaid,
      ownerNubank,
      ownerNubankItems,
      ownerNubankUber,
      ownerInter,
      ownerGrandExpense,
      balance,
      incomeCommittedPct,
      nubankCsvActiveTotal,
      nubankCsvIgnoredTotal,
      nubankCardsTotal,
      nubankAssignedTxTotal,
      nubankUberPoolTxTotal,
      nubankUberPoolCardsTotal,
      nubankUnassignedTxTotal,
      nubankUnassignedCount,
      nubankAllPeopleSum,
      interTotal,
      combinedBillsTotal: round2((nubankCardsTotal || nubankCsvActiveTotal) + interTotal),
      thirdPartyTotal,
      thirdPartyReceived,
      thirdPartyPending,
      uberPoolDiff,
      csvVsCardsDiff,
      splitMismatchTxs
    };
  }

  /**
   * Parses Nubank or Inter CSV text into normalized transaction objects.
   * Handles:
   *  - Header detection (date,title,amount or Data,Lançamento,Valor)
   *  - Comma or semicolon delimiters
   *  - Brazilian decimals ("12,34"), US decimals ("12.34"), and integer-cents export bugs
   *  - Negative lines ("Pagamento recebido", "Desconto Antecipação") flagged as ignored
   */
  function parseBankCSV(csvText, bank = "nubank", rules = []) {
    const lines = String(csvText || "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .split("\n")
      .map(l => l.trim())
      .filter(Boolean);

    if (lines.length === 0) return { items: [], skippedPayments: 0 };

    // Detect delimiter
    const firstLine = lines[0];
    const delimiter = (firstLine.split(";").length > firstLine.split(",").length) ? ";" : ",";

    function splitCsvRow(row) {
      const out = [];
      let cur = "";
      let inQuotes = false;
      for (let i = 0; i < row.length; i++) {
        const ch = row[i];
        if (ch === '"') {
          inQuotes = !inQuotes;
        } else if (ch === delimiter && !inQuotes) {
          out.push(cur.trim());
          cur = "";
        } else {
          cur += ch;
        }
      }
      out.push(cur.trim());
      return out;
    }

    let startIdx = 0;
    const hdr = splitCsvRow(lines[0]).map(h => h.toLowerCase());
    let dateCol = 0, titleCol = 1, amountCol = 2;

    if (hdr.some(h => h.includes("date") || h.includes("data") || h.includes("title") || h.includes("lanç") || h.includes("lanc") || h.includes("descri"))) {
      startIdx = 1;
      const dIdx = hdr.findIndex(h => h.includes("date") || h.includes("data"));
      const tIdx = hdr.findIndex(h => h.includes("title") || h.includes("descri") || h.includes("lanç") || h.includes("lanc") || h.includes("hist"));
      const aIdx = hdr.findIndex(h => h.includes("amount") || h.includes("valor"));
      if (dIdx >= 0) dateCol = dIdx;
      if (tIdx >= 0) titleCol = tIdx;
      if (aIdx >= 0) amountCol = aIdx;
    }

    function normalizeDate(raw) {
      if (!raw) return "";
      if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
      const br = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(raw);
      if (br) return `${br[3]}-${br[2].padStart(2, "0")}-${br[1].padStart(2, "0")}`;
      return raw;
    }

    function parseAmount(raw) {
      if (!raw) return NaN;
      let s = raw.replace(/R\$/gi, "").replace(/\s+/g, "").replace(/"/g, "");
      if (s.includes(",") && s.includes(".")) {
        // e.g. 1.234,56
        s = s.replace(/\./g, "").replace(",", ".");
      } else if (s.includes(",")) {
        s = s.replace(",", ".");
      }
      return parseFloat(s);
    }

    const items = [];
    let skippedPayments = 0;

    for (let i = startIdx; i < lines.length; i++) {
      const cols = splitCsvRow(lines[i]);
      if (cols.length < 3) continue;
      const date = normalizeDate(cols[dateCol]);
      const title = (cols[titleCol] || "").replace(/^"|"$/g, "").trim();
      const amount = parseAmount(cols[amountCol]);
      if (!title || isNaN(amount)) continue;

      if (amount <= 0 || /pagamento recebido|desconto antecipa/i.test(title)) {
        skippedPayments++;
        continue;
      }

      const inst = extractInstallment(title);
      const autoSplits = applySplitRule({ title, amount }, rules);

      let status = "unassigned";
      let splits = [];
      if (autoSplits && autoSplits.length > 0) {
        status = "assigned";
        splits = autoSplits;
      } else if (bank === "nubank" && isUberOr99(title)) {
        status = "uber_pool";
      }

      items.push({
        id: `tx-imp-${Date.now()}-${i}`,
        date,
        title,
        amount: round2(amount),
        installment: inst,
        status,
        splits,
        note: autoSplits ? "Rateio automático por regra" : ""
      });
    }

    return { items, skippedPayments };
  }

  /**
   * Projects active installments forward into future months.
   */
  function computeInstallmentProjections(db, baseMonthId, horizonMonths = 6) {
    const month = db.months[baseMonthId];
    if (!month) return { active: [], timeline: [] };

    const owner = db.people.find(p => p.isOwner) || db.people[0];
    const ownerId = owner ? owner.id : "lucas";

    const active = [];
    for (const tx of month.nubankTransactions || []) {
      if (tx.status === "ignored") continue;
      const inst = tx.installment || extractInstallment(tx.title);
      if (!inst || inst.total <= 1) continue;
      const remaining = Math.max(0, inst.total - inst.current);
      const ownerShare = round2(
        (tx.splits || []).filter(s => s.personId === ownerId).reduce((a, b) => a + b.amount, 0)
      );
      const othersShare = round2(Math.max(0, tx.amount - ownerShare));
      active.push({
        tx,
        current: inst.current,
        total: inst.total,
        remaining,
        remainingValue: round2(remaining * tx.amount),
        ownerShare,
        othersShare
      });
    }

    active.sort((a, b) => b.remaining - a.remaining || b.tx.amount - a.tx.amount);

    const timeline = [];
    for (let step = 1; step <= horizonMonths; step++) {
      const targetId = addMonths(baseMonthId, step);
      let total = 0;
      let ownerTotal = 0;
      let othersTotal = 0;
      let count = 0;
      for (const item of active) {
        if (item.current + step <= item.total) {
          total = round2(total + item.tx.amount);
          ownerTotal = round2(ownerTotal + item.ownerShare);
          othersTotal = round2(othersTotal + item.othersShare);
          count++;
        }
      }
      timeline.push({
        monthId: targetId,
        label: monthIdToLabel(targetId),
        count,
        total,
        ownerTotal,
        othersTotal
      });
    }

    return { active, timeline };
  }

  /**
   * Generates a clean, polite WhatsApp billing summary for a person.
   */
  function buildWhatsAppMessage(summary, personId) {
    const row = summary.peopleMap[personId];
    if (!row) return "";
    const lines = [];
    lines.push(`Oi ${row.person.name}! Segue o resumo das faturas de *${summary.month.label}*:`);
    lines.push("");

    if (row.nubankTotal > 0) {
      lines.push(`*🟣 Nubank — ${formatBRL(row.nubankTotal)}*`);
      for (const dc of row.nubankDedicatedCards) {
        if (dc.amount > 0) {
          lines.push(`• Cartão ${dc.name}: ${formatBRL(dc.amount)}`);
        }
      }
      for (const item of row.nubankItems) {
        const dt = item.tx.date ? ` (${formatDateBR(item.tx.date).slice(0, 5)})` : "";
        const splitHint = Math.abs(item.amount - item.tx.amount) > 0.02
          ? ` [parte de ${formatBRL(item.tx.amount)}]`
          : "";
        lines.push(`• ${item.tx.title}${dt}: ${formatBRL(item.amount)}${splitHint}`);
      }
      for (const adj of row.nubankAdjustments) {
        lines.push(`• ${adj.note || "Ajuste"}: ${formatBRL(adj.amount)}`);
      }
      lines.push("");
    }

    if (row.interTotal > 0) {
      lines.push(`*🟠 Inter — ${formatBRL(row.interTotal)}*`);
      for (const item of row.interItems) {
        const expr = item.entry.expression && item.entry.expression.includes("+")
          ? ` (${item.entry.expression})`
          : "";
        lines.push(`• ${item.entry.title}${expr}: ${formatBRL(item.amount)}`);
      }
      lines.push("");
    }

    lines.push(`*Total: ${formatBRL(row.grandTotal)}*`);
    if (row.paymentStatus === "partial" && row.paidAmount > 0) {
      lines.push(`Já pago: ${formatBRL(row.paidAmount)} | Falta: *${formatBRL(row.remainingToReceive)}*`);
    }
    return lines.join("\n");
  }

  /**
   * Creates a new month pre-populated with fixed expenses, revenues, virtual card templates,
   * and optionally projected recurring installments from the source month.
   */
  function createNextMonth(db, newMonthId, sourceMonthId, options = {}) {
    const src = db.months[sourceMonthId];
    const revenues = src && options.copyRevenues !== false
      ? src.revenues.map((r, i) => ({ id: `rev-${newMonthId}-${i + 1}`, name: r.name, amount: r.amount }))
      : [];

    const personalExpenses = src && options.copyExpenses !== false
      ? src.personalExpenses.map((e, i) => ({
          id: `exp-${newMonthId}-${i + 1}`,
          name: e.name,
          amount: e.amount,
          expression: e.expression || "",
          paid: false,
          note: e.note || ""
        }))
      : [];

    const nubankCards = src && options.copyCards !== false
      ? src.nubankCards.map((c, i) => ({
          id: `nc-${newMonthId}-${i + 1}`,
          name: c.name,
          amount: 0,
          dedicatedPersonId: c.dedicatedPersonId || null,
          isUberPool: !!c.isUberPool
        }))
      : [];

    const nubankTransactions = [];
    if (src && options.projectInstallments) {
      let idx = 1;
      for (const tx of src.nubankTransactions || []) {
        if (tx.status === "ignored") continue;
        const inst = tx.installment || extractInstallment(tx.title);
        if (!inst || inst.current >= inst.total) continue;
        const nextCur = inst.current + 1;
        const newTitle = tx.title.replace(/(\d+)\s*\/\s*(\d+)/, `${nextCur}/${inst.total}`);
        nubankTransactions.push({
          id: `tx-${newMonthId}-proj-${idx++}`,
          date: `${newMonthId}-01`,
          title: newTitle,
          amount: tx.amount,
          installment: { current: nextCur, total: inst.total },
          status: tx.status,
          splits: (tx.splits || []).map(s => ({ personId: s.personId, amount: s.amount })),
          note: `Projetada de ${src.label}`
        });
      }
    }

    return {
      id: newMonthId,
      label: monthIdToLabel(newMonthId),
      sourceTab: "Criado no App",
      revenues,
      personalExpenses,
      nubankCards,
      nubankTransactions,
      interEntries: [],
      personAdjustments: [],
      payments: {},
      auditNotes: []
    };
  }

  return {
    round2,
    formatBRL,
    formatDateBR,
    monthIdToLabel,
    addMonths,
    evalExpression,
    extractInstallment,
    isUberOr99,
    applySplitRule,
    computeMonthSummary,
    parseBankCSV,
    computeInstallmentProjections,
    buildWhatsAppMessage,
    createNextMonth
  };
})();
