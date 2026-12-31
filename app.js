/**
 * Controle de Faturas — Interactive SPA Controller
 * Works seamlessly via local PowerShell server (/api/data) OR standalone file:// (localStorage).
 */

(() => {
  const STORAGE_KEY = "controle_faturas_db_v1";
  const THEME_KEY = "controle_faturas_theme";

  let db = null;
  let serverMode = false;
  let driveLastSync = null;
  let activeTab = "dashboard";
  let saveTimer = null;

  // View-local filter state
  const uiState = {
    nuFilter: "all", // all | assigned | unassigned | uber_pool | installments | ignored
    nuSearch: "",
    nuPersonFilter: "all",
    interFilter: "all"
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function uid(prefix = "id") {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function toast(message) {
    const c = $("#toastContainer");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = message;
    c.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  function setSaveBadge(text, cls = "") {
    const b = $("#saveStatus");
    if (!b) return;
    b.textContent = text;
    b.className = `save-badge ${cls}`.trim();
  }

  function updateDriveUI(state = "") {
    const dot = $("#driveDot");
    const lbl = $("#driveBtnLabel");
    if (!dot || !lbl) return;
    if (state === "syncing") {
      dot.className = "drive-dot syncing";
      lbl.textContent = "Sincronizando...";
    } else if (typeof DriveSync !== "undefined" && DriveSync.isConnected()) {
      dot.className = "drive-dot connected";
      lbl.textContent = "Drive Conectado";
    } else {
      dot.className = "drive-dot";
      lbl.textContent = "Google Drive";
    }
  }

  function getSortedMonthIds() {
    return Object.keys(db.months || {}).sort();
  }

  function getPerson(pid) {
    return (db.people || []).find(p => p.id === pid) || { id: pid, name: pid, color: "#64748b", isOwner: false };
  }

  function getActiveMonthId() {
    const ids = getSortedMonthIds();
    if (db.activeMonthId && db.months[db.activeMonthId]) return db.activeMonthId;
    return ids[ids.length - 1] || null;
  }

  /* ================= PERSISTENCE ================= */
  async function loadDatabase() {
    // 1. Try local server first
    if (window.location.protocol.startsWith("http")) {
      try {
        const res = await fetch("/api/data", { cache: "no-store" });
        if (res.ok) {
          db = await res.json();
          serverMode = true;
          setSaveBadge("Conectado ao disco", "");
          return;
        }
      } catch {
        // fallback below
      }
    }

    // 2. Try localStorage
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        db = JSON.parse(saved);
        serverMode = false;
        setSaveBadge("Modo navegador (localStorage)", "warn");
        return;
      }
    } catch {
      // ignore
    }

    // 3. Fallback to pre-loaded seed
    if (window.__SEED_DATA__) {
      db = JSON.parse(JSON.stringify(window.__SEED_DATA__));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
      setSaveBadge("Modo navegador (seed inicial)", "warn");
      return;
    }

    // 4. Empty DB
    db = { version: 1, ownerName: "Lucas", activeMonthId: "2027-01", people: [], splitRules: [], months: {} };
    setSaveBadge("Novo banco", "warn");
  }

  function scheduleSave() {
    if (db) db.updatedAt = new Date().toISOString();
    setSaveBadge("Salvando...", "saving");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persistNow, 350);
  }

  async function persistNow() {
    if (!db) return;
    if (!db.updatedAt) db.updatedAt = new Date().toISOString();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    } catch {
      // ignore quota error
    }

    let pcOk = false;
    let driveOk = false;

    if (serverMode) {
      try {
        const res = await fetch("/api/data", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(db, null, 2)
        });
        pcOk = res.ok;
      } catch {
        pcOk = false;
      }
    }

    if (typeof DriveSync !== "undefined" && DriveSync.isConnected()) {
      try {
        updateDriveUI("syncing");
        await DriveSync.uploadData(db);
        driveOk = true;
        driveLastSync = new Date();
        updateDriveUI();
      } catch (err) {
        updateDriveUI();
        toast(err.message || "Erro ao sincronizar com Google Drive.");
      }
    }

    if (serverMode && driveOk) setSaveBadge("Salvo (PC + Drive)", "");
    else if (serverMode && pcOk) setSaveBadge("Salvo em financas.json", "");
    else if (driveOk) setSaveBadge("Salvo no Google Drive", "");
    else if (serverMode && !pcOk) setSaveBadge("Erro ao salvar no PC", "warn");
    else setSaveBadge("Salvo no navegador", "warn");
  }

  /* ================= MODAL ENGINE ================= */
  function openModal({ title, bodyHtml, footerHtml, onMount }) {
    $("#modalTitle").textContent = title;
    $("#modalBody").innerHTML = bodyHtml;
    $("#modalFooter").innerHTML = footerHtml || "";
    $("#modalBackdrop").classList.remove("hidden");
    if (onMount) onMount($("#modalCard"));
  }

  function closeModal() {
    $("#modalBackdrop").classList.add("hidden");
  }

  /* ================= THEME & HEADER ================= */
  function initTheme() {
    const saved = localStorage.getItem(THEME_KEY) || "light";
    document.documentElement.setAttribute("data-theme", saved);
    $("#btnTheme").textContent = saved === "dark" ? "\u2600" : "\u263D";
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme") || "light";
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem(THEME_KEY, next);
    $("#btnTheme").textContent = next === "dark" ? "\u2600" : "\u263D";
  }

  function renderMonthSelector() {
    const sel = $("#monthSelect");
    const ids = getSortedMonthIds();
    const curId = getActiveMonthId();
    sel.innerHTML = ids
      .map(id => `<option value="${esc(id)}" ${id === curId ? "selected" : ""}>${esc(db.months[id].label || id)}</option>`)
      .join("");
    const idx = ids.indexOf(curId);
    $("#btnPrevMonth").disabled = idx <= 0;
    $("#btnNextMonth").disabled = idx < 0 || idx >= ids.length - 1;
  }

  function switchMonth(monthId) {
    if (!db.months[monthId]) return;
    db.activeMonthId = monthId;
    scheduleSave();
    renderAll();
  }

  /* ================= RENDER ROUTER ================= */
  function renderAll() {
    renderMonthSelector();
    $$("#mainNav .tab-btn").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.tab === activeTab);
    });

    const monthId = getActiveMonthId();
    const summary = FinanceEngine.computeMonthSummary(db, monthId);
    const view = $("#appView");

    if (!summary) {
      view.innerHTML = `
        <div class="card cloud-gate">
          <div class="brand-logo" style="margin:0 auto;width:54px;height:54px;border-radius:16px;">
            <span class="dot-nu" style="width:12px;height:12px;"></span>
            <span class="dot-in" style="width:12px;height:12px;"></span>
          </div>
          <h2>Conecte seu Google Drive Privado</h2>
          <p>Por segurança, esta versão na nuvem <b>não armazena nenhum dado pessoal no servidor</b>. Faça login na sua conta Google para carregar e sincronizar seu arquivo privado <code>controle-faturas-dados.json</code>.</p>
          <div class="toolbar-group" style="justify-content:center;">
            <button class="btn btn-primary" id="gateConnectDrive">Conectar com Google Drive</button>
            <button class="btn" id="gateImportBackup">Restaurar Backup (.json)</button>
            <button class="btn btn-ghost" id="gateNewMonth">Começar do Zero</button>
          </div>
        </div>
      `;
      $("#gateConnectDrive", view).onclick = () => openDriveSyncModal();
      $("#gateImportBackup", view).onclick = () => openBackupModal();
      $("#gateNewMonth", view).onclick = () => openNewMonthModal();
      return;
    }

    switch (activeTab) {
      case "dashboard": renderDashboard(view, summary); break;
      case "nubank": renderNubank(view, summary); break;
      case "inter": renderInter(view, summary); break;
      case "personal": renderPersonal(view, summary); break;
      case "people": renderPeople(view, summary); break;
      case "installments": renderInstallments(view, summary); break;
      case "history": renderHistory(view, summary); break;
      default: renderDashboard(view, summary);
    }
  }

  /* ================= 1. DASHBOARD ================= */
  function renderDashboard(view, s) {
    const balCls = s.balance >= 0 ? "kpi-positive" : "kpi-negative";
    const pctClamped = Math.min(100, Math.max(0, s.incomeCommittedPct));
    const pctColor = s.incomeCommittedPct > 100 ? "var(--red)" : s.incomeCommittedPct > 85 ? "var(--amber)" : "var(--green)";
    const recvPct = s.thirdPartyTotal > 0 ? Math.round((s.thirdPartyReceived / s.thirdPartyTotal) * 100) : 100;

    // Stacked bar proportions for owner expenses
    const tot = Math.max(0.01, s.ownerGrandExpense);
    const pNuItems = (s.ownerNubankItems / tot) * 100;
    const pNuUber = (s.ownerNubankUber / tot) * 100;
    const pInter = (s.ownerInter / tot) * 100;
    const pFix = (s.personalExpensesTotal / tot) * 100;

    // Reconciliation alerts
    const alerts = [];
    if (s.nubankUnassignedCount > 0) {
      alerts.push({
        type: "warn",
        msg: `Há <b>${s.nubankUnassignedCount} transação(ões) sem dono</b> no Nubank somando <b>${FinanceEngine.formatBRL(s.nubankUnassignedTxTotal)}</b>. <button class="btn btn-xs" id="goUnassigned">Revisar agora</button>`
      });
    }
    if (s.splitMismatchTxs.length > 0) {
      alerts.push({
        type: "err",
        msg: `<b>${s.splitMismatchTxs.length} transação(ões)</b> têm soma de rateio diferente do valor da compra no Nubank.`
      });
    }
    if (Math.abs(s.uberPoolDiff) > 5) {
      alerts.push({
        type: "info",
        msg: `Pool Uber/99: corridas sem dono no CSV somam <b>${FinanceEngine.formatBRL(s.nubankUberPoolTxTotal)}</b> vs cartões Uber/99 informados <b>${FinanceEngine.formatBRL(s.nubankUberPoolCardsTotal)}</b> (diferença de ${FinanceEngine.formatBRL(s.uberPoolDiff)}).`
      });
    }
    if (s.month.auditNotes && s.month.auditNotes.length > 0) {
      alerts.push({
        type: "ok",
        msg: `<b>Correções aplicadas na migração deste mês:</b><ul style="margin:6px 0 0 18px;padding:0;">${s.month.auditNotes.map(n => `<li>${esc(n)}</li>`).join("")}</ul>`
      });
    }

    const thirdRows = s.thirdParties.length === 0
      ? `<div class="empty-state">Nenhuma cobrança de terceiros neste mês.</div>`
      : `<div class="table-wrap"><table>
          <thead><tr><th>Pessoa</th><th class="text-right">Nubank</th><th class="text-right">Inter</th><th class="text-right">Total</th><th>Status</th><th></th></tr></thead>
          <tbody>
            ${s.thirdParties.map(r => {
              const stBadge = r.paymentStatus === "paid"
                ? `<span class="badge badge-green">Pago</span>`
                : r.paymentStatus === "partial"
                ? `<span class="badge badge-amber">Parcial (${FinanceEngine.formatBRL(r.paidAmount)})</span>`
                : `<span class="badge badge-red">Pendente</span>`;
              return `<tr>
                <td><span class="person-chip"><span class="person-dot" style="background:${esc(r.person.color)}"></span>${esc(r.person.name)}</span></td>
                <td class="text-right num">${FinanceEngine.formatBRL(r.nubankTotal)}</td>
                <td class="text-right num">${FinanceEngine.formatBRL(r.interTotal)}</td>
                <td class="text-right num"><b>${FinanceEngine.formatBRL(r.grandTotal)}</b></td>
                <td>${stBadge}</td>
                <td class="text-right"><button class="btn btn-xs" data-wa="${esc(r.person.id)}">WhatsApp</button></td>
              </tr>`;
            }).join("")}
          </tbody>
        </table></div>`;

    view.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Receitas do Mês</div>
          <div class="kpi-value num">${FinanceEngine.formatBRL(s.revenuesTotal)}</div>
          <div class="kpi-foot">
            <span>${(s.month.revenues || []).map(r => `${esc(r.name)}: ${FinanceEngine.formatBRL(r.amount)}`).join(" • ") || "Sem receitas lançadas"}</span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-label">Sua Despesa Total</div>
          <div class="kpi-value num">${FinanceEngine.formatBRL(s.ownerGrandExpense)}</div>
          <div class="kpi-foot">
            <span>Comprometimento da renda</span>
            <b class="num">${s.revenuesTotal > 0 ? s.incomeCommittedPct.toFixed(1) + "%" : "—"}</b>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${pctClamped}%;background:${pctColor}"></div></div>
        </div>

        <div class="kpi-card">
          <div class="kpi-label">Saldo / O Que Sobra</div>
          <div class="kpi-value num ${balCls}">${s.balance >= 0 ? "+" : ""}${FinanceEngine.formatBRL(s.balance)}</div>
          <div class="kpi-foot">
            <span>${s.balance >= 0 ? "Dentro do orçamento" : "Acima das receitas do mês"}</span>
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-label">A Receber de Terceiros</div>
          <div class="kpi-value num">${FinanceEngine.formatBRL(s.thirdPartyPending)}</div>
          <div class="kpi-foot">
            <span>Total terceiros: ${FinanceEngine.formatBRL(s.thirdPartyTotal)}</span>
            <b class="num">${recvPct}% pago</b>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${recvPct}%;background:var(--green)"></div></div>
        </div>
      </div>

      ${alerts.map(a => `<div class="alert alert-${a.type}"><div>${a.msg}</div></div>`).join("")}

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Composição da Sua Despesa (${esc(s.ownerSummary.person.name)})</h3>
            <span class="badge badge-gray num">${FinanceEngine.formatBRL(s.ownerGrandExpense)}</span>
          </div>

          <div class="stacked-bar" title="Distribuição das suas despesas">
            <div class="stacked-seg" style="width:${pNuItems}%;background:var(--nu);" title="Nubank Compras: ${FinanceEngine.formatBRL(s.ownerNubankItems)}"></div>
            <div class="stacked-seg" style="width:${pNuUber}%;background:#c084fc;" title="Nubank Uber: ${FinanceEngine.formatBRL(s.ownerNubankUber)}"></div>
            <div class="stacked-seg" style="width:${pInter}%;background:var(--in);" title="Inter: ${FinanceEngine.formatBRL(s.ownerInter)}"></div>
            <div class="stacked-seg" style="width:${pFix}%;background:var(--blue);" title="Fixas/Pessoais: ${FinanceEngine.formatBRL(s.personalExpensesTotal)}"></div>
          </div>

          <div class="formula-box">
            <div class="formula-line">
              <span><span class="pill-dot" style="background:var(--nu)"></span> Nubank — Compras &amp; Parcelas</span>
              <b class="num">${FinanceEngine.formatBRL(s.ownerNubankItems)}</b>
            </div>
            <div class="formula-line">
              <span><span class="pill-dot" style="background:#c084fc"></span> Nubank — Cartão Lucas Uber</span>
              <b class="num">${FinanceEngine.formatBRL(s.ownerNubankUber)}</b>
            </div>
            <div class="formula-line">
              <span><span class="pill-dot" style="background:var(--in)"></span> Fatura Inter (sua parte)</span>
              <b class="num">${FinanceEngine.formatBRL(s.ownerInter)}</b>
            </div>
            <div class="formula-line">
              <span><span class="pill-dot" style="background:var(--blue)"></span> Despesas Pessoais / Fixas</span>
              <b class="num">${FinanceEngine.formatBRL(s.personalExpensesTotal)}</b>
            </div>
            <div class="formula-line formula-total">
              <span>DESPESA TOTAL</span>
              <span class="num">${FinanceEngine.formatBRL(s.ownerGrandExpense)}</span>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Faturas Totais (Você + Terceiros)</h3>
            <span class="badge badge-gray num">${FinanceEngine.formatBRL(s.combinedBillsTotal)}</span>
          </div>
          <div class="grid-2" style="margin-bottom:10px;">
            <div class="vcard-item" style="border-left:4px solid var(--nu)">
              <div class="vcard-top"><span>Fatura Nubank</span><span class="badge badge-nu">CSV + Cartões</span></div>
              <div class="num" style="font-size:1.25rem;font-weight:800;">${FinanceEngine.formatBRL(s.nubankCardsTotal || s.nubankCsvActiveTotal)}</div>
              <div class="card-sub">CSV ativo: ${FinanceEngine.formatBRL(s.nubankCsvActiveTotal)}</div>
              <div class="card-sub">Sua parte: <b>${FinanceEngine.formatBRL(s.ownerNubank)}</b></div>
            </div>
            <div class="vcard-item" style="border-left:4px solid var(--in)">
              <div class="vcard-top"><span>Fatura Inter</span><span class="badge badge-in">Híbrido</span></div>
              <div class="num" style="font-size:1.25rem;font-weight:800;">${FinanceEngine.formatBRL(s.interTotal)}</div>
              <div class="card-sub">Lançamentos: ${(s.month.interEntries || []).length}</div>
              <div class="card-sub">Sua parte: <b>${FinanceEngine.formatBRL(s.ownerInter)}</b></div>
            </div>
          </div>
          <div class="toolbar-group">
            <button class="btn btn-primary btn-sm" id="dashGoNubank">Abrir Nubank</button>
            <button class="btn btn-inter btn-sm" id="dashGoInter">Abrir Inter</button>
            <button class="btn btn-sm" id="dashGoPeople">Cobranças (${s.thirdParties.length})</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Resumo de Terceiros no Mês (Nubank + Inter)</h3>
          <button class="btn btn-sm" id="dashOpenPeople">Gerenciar Pagamentos &rarr;</button>
        </div>
        ${thirdRows}
      </div>
    `;

    const goUn = $("#goUnassigned", view);
    if (goUn) goUn.onclick = () => { uiState.nuFilter = "unassigned"; activeTab = "nubank"; renderAll(); };
    $("#dashGoNubank", view).onclick = () => { activeTab = "nubank"; renderAll(); };
    $("#dashGoInter", view).onclick = () => { activeTab = "inter"; renderAll(); };
    $("#dashGoPeople", view).onclick = () => { activeTab = "people"; renderAll(); };
    $("#dashOpenPeople", view).onclick = () => { activeTab = "people"; renderAll(); };
    $$("[data-wa]", view).forEach(btn => {
      btn.onclick = () => copyWhatsApp(s, btn.dataset.wa);
    });
  }

  /* ================= 2. FATURA NUBANK ================= */
  function renderNubank(view, s) {
    const m = s.month;
    const txs = m.nubankTransactions || [];

    const filtered = txs.filter(tx => {
      if (uiState.nuFilter === "assigned" && tx.status !== "assigned") return false;
      if (uiState.nuFilter === "unassigned" && tx.status !== "unassigned") return false;
      if (uiState.nuFilter === "uber_pool" && tx.status !== "uber_pool") return false;
      if (uiState.nuFilter === "ignored" && tx.status !== "ignored") return false;
      if (uiState.nuFilter === "installments" && !(tx.installment || FinanceEngine.extractInstallment(tx.title))) return false;
      if (uiState.nuPersonFilter !== "all") {
        const hasP = (tx.splits || []).some(sp => sp.personId === uiState.nuPersonFilter);
        if (!hasP) return false;
      }
      if (uiState.nuSearch) {
        const q = uiState.nuSearch.toLowerCase();
        if (!(tx.title || "").toLowerCase().includes(q) && !(tx.note || "").toLowerCase().includes(q)) return false;
      }
      return true;
    });

    const counts = {
      all: txs.length,
      assigned: txs.filter(t => t.status === "assigned").length,
      unassigned: txs.filter(t => t.status === "unassigned").length,
      uber_pool: txs.filter(t => t.status === "uber_pool").length,
      installments: txs.filter(t => t.installment || FinanceEngine.extractInstallment(t.title)).length,
      ignored: txs.filter(t => t.status === "ignored").length
    };

    view.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title"><span class="pill-dot nu"></span> Cartões Virtuais &amp; Físico (Nubank)</h3>
            <span class="card-sub">Cartões marcados como <b>Pool Uber/99</b> somam automaticamente ao total da pessoa (sem ignorar outras compras dela).</span>
          </div>
          <div class="toolbar-group">
            <span class="badge badge-nu num">Soma Cartões: ${FinanceEngine.formatBRL(s.nubankCardsTotal)}</span>
            <button class="btn btn-sm" id="btnAddVCard">+ Cartão</button>
          </div>
        </div>

        <div class="vcards-grid">
          ${(m.nubankCards || []).map(c => {
            const p = c.dedicatedPersonId ? getPerson(c.dedicatedPersonId) : null;
            return `<div class="vcard-item ${c.dedicatedPersonId ? "dedicated" : ""}">
              <div class="vcard-top">
                <span>${esc(c.name)}</span>
                <button class="icon-btn" style="width:22px;height:22px;font-size:0.85rem;" data-edit-vcard="${esc(c.id)}" title="Configurar vínculo / excluir">&#9881;</button>
              </div>
              <input type="text" class="vcard-input num" data-vcard-amt="${esc(c.id)}" value="${String(c.amount).replace(".", ",")}" title="Aceita soma, ex: 50,44+75,3" />
              <div class="card-sub">${p ? `Soma auto &rarr; <b>${esc(p.name)}</b>` : "Informativo / já rateado abaixo"}</div>
            </div>`;
          }).join("")}
        </div>

        <div class="divider"></div>
        <div class="toolbar" style="margin-bottom:0;">
          <div class="card-sub">
            Conciliação Uber/99: <b>${counts.uber_pool} corridas no Pool</b> (${FinanceEngine.formatBRL(s.nubankUberPoolTxTotal)}) vs Cartões Pool (${FinanceEngine.formatBRL(s.nubankUberPoolCardsTotal)})
            &nbsp;|&nbsp; CSV Ativo: <b>${FinanceEngine.formatBRL(s.nubankCsvActiveTotal)}</b>
            &nbsp;|&nbsp; Soma Rateada (todas pessoas): <b>${FinanceEngine.formatBRL(s.nubankAllPeopleSum)}</b>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="toolbar">
          <div class="toolbar-group">
            <button class="btn btn-primary btn-sm" id="btnImportNuCsv">Importar CSV Nubank</button>
            <button class="btn btn-sm" id="btnAddNuTx">+ Nova Compra</button>
            <button class="btn btn-sm" id="btnApplyRules" title="Aplica suas regras automáticas nas transações sem dono">&#9889; Aplicar Regras</button>
          </div>
          <div class="toolbar-group">
            <input type="text" id="nuSearchInput" placeholder="Buscar loja ou observação..." value="${esc(uiState.nuSearch)}" style="width:220px;" />
            <select id="nuPersonSelect">
              <option value="all">Todas as pessoas</option>
              ${db.people.map(p => `<option value="${esc(p.id)}" ${uiState.nuPersonFilter === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
            </select>
          </div>
        </div>

        <div class="filter-pills" style="margin-bottom:12px;">
          ${[
            ["all", `Todas (${counts.all})`],
            ["assigned", `Rateadas (${counts.assigned})`],
            ["unassigned", `Sem dono (${counts.unassigned})`],
            ["uber_pool", `Pool Uber/99 (${counts.uber_pool})`],
            ["installments", `Parceladas (${counts.installments})`],
            ["ignored", `Estornadas/Ignoradas (${counts.ignored})`]
          ].map(([k, lbl]) => `<button class="filter-pill ${uiState.nuFilter === k ? "active" : ""}" data-nu-filter="${k}">${lbl}</button>`).join("")}
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Data</th>
                <th>Descrição</th>
                <th class="text-right">Valor</th>
                <th>Rateio / Status</th>
                <th class="text-right">Ações</th>
              </tr>
            </thead>
            <tbody>
              ${filtered.length === 0
                ? `<tr><td colspan="5" class="empty-state">Nenhuma transação encontrada para este filtro.</td></tr>`
                : filtered.map(tx => {
                    const inst = tx.installment || FinanceEngine.extractInstallment(tx.title);
                    const rowCls = tx.status === "ignored" ? "row-ignored" : tx.status === "unassigned" ? "row-unassigned" : "";
                    let statusHtml = "";
                    if (tx.status === "ignored") {
                      statusHtml = `<span class="badge badge-gray">Estornada / Ignorada</span>`;
                    } else if (tx.status === "uber_pool") {
                      statusHtml = `<span class="badge badge-nu">Pool Uber/99 (via cartão)</span>`;
                    } else if (tx.splits && tx.splits.length > 0) {
                      const sSum = FinanceEngine.round2(tx.splits.reduce((a, b) => a + b.amount, 0));
                      const mismatch = Math.abs(sSum - tx.amount) > 0.05;
                      statusHtml = tx.splits.map(sp => {
                        const p = getPerson(sp.personId);
                        return `<span class="person-chip"><span class="person-dot" style="background:${esc(p.color)}"></span>${esc(p.name)} <b class="num">${FinanceEngine.formatBRL(sp.amount)}</b></span>`;
                      }).join("") + (mismatch ? ` <span class="badge badge-red" title="Soma dos rateios (${FinanceEngine.formatBRL(sSum)}) difere da compra">! Dif</span>` : "");
                    } else {
                      statusHtml = `<span class="badge badge-amber">Sem dono</span>`;
                    }
                    return `<tr class="${rowCls}">
                      <td class="num">${FinanceEngine.formatDateBR(tx.date)}</td>
                      <td>
                        <b>${esc(tx.title)}</b>
                        ${inst ? `<span class="badge badge-gray" style="margin-left:4px;">${inst.current}/${inst.total}</span>` : ""}
                        ${tx.note ? `<div class="card-sub">${esc(tx.note)}</div>` : ""}
                      </td>
                      <td class="text-right num"><b>${FinanceEngine.formatBRL(tx.amount)}</b></td>
                      <td>${statusHtml}</td>
                      <td class="text-right" style="white-space:nowrap;">
                        <button class="btn btn-xs btn-primary" data-split-tx="${esc(tx.id)}">Ratear</button>
                        <button class="btn btn-xs" data-toggle-ignore="${esc(tx.id)}" title="Marcar/desmarcar estorno ou parcelamento na fatura">${tx.status === "ignored" ? "Restaurar" : "Estornar"}</button>
                        <button class="btn btn-xs btn-danger" data-del-tx="${esc(tx.id)}" title="Excluir">&times;</button>
                      </td>
                    </tr>`;
                  }).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;

    // Bindings
    $$("[data-vcard-amt]", view).forEach(inp => {
      inp.onchange = () => {
        const card = m.nubankCards.find(c => c.id === inp.dataset.vcardAmt);
        const ev = FinanceEngine.evalExpression(inp.value);
        if (card && ev.ok) {
          card.amount = ev.value;
          scheduleSave();
          renderAll();
        } else {
          toast("Valor ou expressão inválida.");
        }
      };
    });

    $$("[data-edit-vcard]", view).forEach(btn => {
      btn.onclick = () => openVCardModal(m, btn.dataset.editVcard);
    });
    $("#btnAddVCard", view).onclick = () => openVCardModal(m, null);
    $("#btnImportNuCsv", view).onclick = () => openCsvImportModal("nubank");
    $("#btnAddNuTx", view).onclick = () => openAddNubankTxModal();
    $("#btnApplyRules", view).onclick = () => {
      let applied = 0;
      for (const tx of m.nubankTransactions) {
        if (tx.status === "unassigned") {
          const sp = FinanceEngine.applySplitRule(tx, db.splitRules);
          if (sp && sp.length > 0) {
            tx.splits = sp;
            tx.status = "assigned";
            tx.note = tx.note || "Regra automática";
            applied++;
          }
        }
      }
      if (applied > 0) {
        scheduleSave();
        renderAll();
        toast(`${applied} transação(ões) rateada(s) automaticamente!`);
      } else {
        toast("Nenhuma transação sem dono correspondeu às regras salvas.");
      }
    };

    $("#nuSearchInput", view).oninput = e => {
      const pos = e.target.selectionStart;
      uiState.nuSearch = e.target.value;
      renderNubank(view, FinanceEngine.computeMonthSummary(db, s.monthId));
      const inp = $("#nuSearchInput", view);
      if (inp) { inp.focus(); inp.setSelectionRange(pos, pos); }
    };
    $("#nuPersonSelect", view).onchange = e => { uiState.nuPersonFilter = e.target.value; renderAll(); };
    $$("[data-nu-filter]", view).forEach(b => {
      b.onclick = () => { uiState.nuFilter = b.dataset.nuFilter; renderAll(); };
    });

    $$("[data-split-tx]", view).forEach(b => {
      b.onclick = () => openSplitTxModal(b.dataset.splitTx);
    });
    $$("[data-toggle-ignore]", view).forEach(b => {
      b.onclick = () => {
        const tx = m.nubankTransactions.find(t => t.id === b.dataset.toggleIgnore);
        if (!tx) return;
        if (tx.status === "ignored") {
          tx.status = (tx.splits && tx.splits.length > 0) ? "assigned" : (FinanceEngine.isUberOr99(tx.title) ? "uber_pool" : "unassigned");
        } else {
          tx.status = "ignored";
        }
        scheduleSave();
        renderAll();
      };
    });
    $$("[data-del-tx]", view).forEach(b => {
      b.onclick = () => {
        if (!confirm("Excluir esta transação do Nubank?")) return;
        m.nubankTransactions = m.nubankTransactions.filter(t => t.id !== b.dataset.delTx);
        scheduleSave();
        renderAll();
      };
    });
  }

  /* ================= 3. FATURA INTER (HÍBRIDO) ================= */
  function renderInter(view, s) {
    const m = s.month;
    const entries = m.interEntries || [];

    // Per-person Inter summary cards
    const perPerson = s.peopleList.filter(r => r.interTotal > 0).sort((a, b) => b.interTotal - a.interTotal);

    view.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title"><span class="pill-dot in"></span> Fatura Inter — Resumo por Pessoa</h3>
            <span class="card-sub">Suporta tanto <b>resumo rápido por pessoa</b> (com soma tipo <code>18,3+55,66+49,99</code>) quanto <b>itens detalhados / CSV</b>.</span>
          </div>
          <span class="badge badge-in num" style="font-size:0.86rem;">Total Inter: ${FinanceEngine.formatBRL(s.interTotal)}</span>
        </div>

        <div class="vcards-grid">
          ${perPerson.length === 0
            ? `<div class="card-sub">Nenhum lançamento no Inter neste mês.</div>`
            : perPerson.map(r => `
              <div class="vcard-item" style="border-left:4px solid ${esc(r.person.color)}">
                <div class="vcard-top">
                  <span>${esc(r.person.name)}</span>
                  ${r.person.isOwner ? `<span class="badge badge-nu">Você</span>` : ""}
                </div>
                <div class="num" style="font-size:1.18rem;font-weight:800;">${FinanceEngine.formatBRL(r.interTotal)}</div>
                <div class="card-sub">${r.interItems.length} lançamento(s)</div>
              </div>
            `).join("")}
        </div>
      </div>

      <div class="card">
        <div class="toolbar">
          <div class="toolbar-group">
            <button class="btn btn-inter btn-sm" id="btnAddInterSummary">+ Resumo por Pessoa</button>
            <button class="btn btn-sm" id="btnAddInterDetail">+ Item Detalhado</button>
            <button class="btn btn-sm" id="btnImportInterCsv">Importar CSV Inter</button>
          </div>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Tipo</th>
                <th>Data</th>
                <th>Descrição / Expressão</th>
                <th class="text-right">Valor</th>
                <th>Rateio</th>
                <th class="text-right">Ações</th>
              </tr>
            </thead>
            <tbody>
              ${entries.length === 0
                ? `<tr><td colspan="6" class="empty-state">Nenhum lançamento do Inter. Use os botões acima para lançar um resumo por pessoa ou importar CSV.</td></tr>`
                : entries.map(ie => {
                    const canExplode = ie.expression && /^\s*[\d.,]+(\s*\+\s*[\d.,]+)+\s*$/.test(ie.expression);
                    const splitsHtml = (ie.splits || []).map(sp => {
                      const p = getPerson(sp.personId);
                      return `<span class="person-chip"><span class="person-dot" style="background:${esc(p.color)}"></span>${esc(p.name)} <b class="num">${FinanceEngine.formatBRL(sp.amount)}</b></span>`;
                    }).join("");
                    return `<tr>
                      <td><span class="badge ${ie.mode === "detailed" ? "badge-green" : "badge-in"}">${ie.mode === "detailed" ? "Detalhado" : "Resumo"}</span></td>
                      <td class="num">${FinanceEngine.formatDateBR(ie.date)}</td>
                      <td>
                        <b>${esc(ie.title)}</b>
                        ${ie.expression ? `<div class="card-sub"><code>= ${esc(ie.expression)}</code></div>` : ""}
                        ${ie.note ? `<div class="card-sub">${esc(ie.note)}</div>` : ""}
                      </td>
                      <td class="text-right num"><b>${FinanceEngine.formatBRL(ie.amount)}</b></td>
                      <td>${splitsHtml || `<span class="badge badge-amber">Sem dono</span>`}</td>
                      <td class="text-right" style="white-space:nowrap;">
                        ${canExplode ? `<button class="btn btn-xs" data-explode-inter="${esc(ie.id)}" title="Separar cada parcela da soma em itens individuais">Quebrar</button>` : ""}
                        <button class="btn btn-xs" data-edit-inter="${esc(ie.id)}">Editar</button>
                        <button class="btn btn-xs btn-danger" data-del-inter="${esc(ie.id)}">&times;</button>
                      </td>
                    </tr>`;
                  }).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;

    $("#btnAddInterSummary", view).onclick = () => openInterModal("summary", null);
    $("#btnAddInterDetail", view).onclick = () => openInterModal("detailed", null);
    $("#btnImportInterCsv", view).onclick = () => openCsvImportModal("inter");

    $$("[data-edit-inter]", view).forEach(b => {
      b.onclick = () => {
        const ie = m.interEntries.find(x => x.id === b.dataset.editInter);
        if (ie) openInterModal(ie.mode || "summary", ie);
      };
    });

    $$("[data-explode-inter]", view).forEach(b => {
      b.onclick = () => {
        const ie = m.interEntries.find(x => x.id === b.dataset.explodeInter);
        if (!ie || !ie.expression) return;
        const terms = ie.expression.split("+").map(t => FinanceEngine.evalExpression(t)).filter(r => r.ok && r.value > 0);
        if (terms.length <= 1) return;
        const pid = (ie.splits && ie.splits[0]) ? ie.splits[0].personId : s.ownerId;
        const pName = getPerson(pid).name;
        const newItems = terms.map((t, i) => ({
          id: uid("in"),
          date: ie.date,
          title: `Compra Inter #${i + 1} (${pName})`,
          mode: "detailed",
          expression: "",
          amount: t.value,
          splits: [{ personId: pid, amount: t.value }],
          note: `Desmembrado de ${ie.title}`
        }));
        const idx = m.interEntries.indexOf(ie);
        m.interEntries.splice(idx, 1, ...newItems);
        scheduleSave();
        renderAll();
        toast(`Quebrado em ${newItems.length} itens detalhados!`);
      };
    });

    $$("[data-del-inter]", view).forEach(b => {
      b.onclick = () => {
        if (!confirm("Excluir este lançamento do Inter?")) return;
        m.interEntries = m.interEntries.filter(x => x.id !== b.dataset.delInter);
        scheduleSave();
        renderAll();
      };
    });
  }

  /* ================= 4. FIXAS & RECEITAS ================= */
  function renderPersonal(view, s) {
    const m = s.month;
    const exps = m.personalExpenses || [];
    const revs = m.revenues || [];

    view.innerHTML = `
      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Despesas Pessoais / Fixas (Fora dos Cartões)</h3>
              <span class="card-sub">Pago: ${FinanceEngine.formatBRL(s.personalExpensesPaid)} de ${FinanceEngine.formatBRL(s.personalExpensesTotal)}</span>
            </div>
            <div class="toolbar-group">
              <button class="btn btn-sm" id="btnCopyPrevExp" title="Copiar despesas fixas do mês anterior">Copiar anterior</button>
              <button class="btn btn-primary btn-sm" id="btnAddExp">+ Despesa</button>
            </div>
          </div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style="width:36px;">Pago</th>
                  <th>Despesa</th>
                  <th class="text-right">Valor</th>
                  <th class="text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                ${exps.length === 0
                  ? `<tr><td colspan="4" class="empty-state">Nenhuma despesa fixa cadastrada neste mês.</td></tr>`
                  : exps.map(e => `<tr>
                    <td><input type="checkbox" data-exp-paid="${esc(e.id)}" ${e.paid ? "checked" : ""} /></td>
                    <td>
                      <b>${esc(e.name)}</b>
                      ${e.expression ? `<div class="card-sub"><code>= ${esc(e.expression)}</code></div>` : ""}
                      ${e.note ? `<div class="card-sub">${esc(e.note)}</div>` : ""}
                    </td>
                    <td class="text-right num"><b>${FinanceEngine.formatBRL(e.amount)}</b></td>
                    <td class="text-right" style="white-space:nowrap;">
                      <button class="btn btn-xs" data-edit-exp="${esc(e.id)}">Editar</button>
                      <button class="btn btn-xs btn-danger" data-del-exp="${esc(e.id)}">&times;</button>
                    </td>
                  </tr>`).join("")}
              </tbody>
              <tfoot>
                <tr>
                  <td colspan="2"><b>TOTAL DESPESAS FIXAS</b></td>
                  <td class="text-right num"><b>${FinanceEngine.formatBRL(s.personalExpensesTotal)}</b></td>
                  <td></td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>

        <div>
          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Receitas do Mês</h3>
              <button class="btn btn-green btn-sm" id="btnAddRev">+ Receita</button>
            </div>
            <div class="table-wrap">
              <table>
                <thead><tr><th>Fonte</th><th class="text-right">Valor</th><th class="text-right">Ações</th></tr></thead>
                <tbody>
                  ${revs.length === 0
                    ? `<tr><td colspan="3" class="empty-state">Sem receitas lançadas neste mês.</td></tr>`
                    : revs.map(r => `<tr>
                      <td><b>${esc(r.name)}</b></td>
                      <td class="text-right num"><b>${FinanceEngine.formatBRL(r.amount)}</b></td>
                      <td class="text-right">
                        <button class="btn btn-xs" data-edit-rev="${esc(r.id)}">Editar</button>
                        <button class="btn btn-xs btn-danger" data-del-rev="${esc(r.id)}">&times;</button>
                      </td>
                    </tr>`).join("")}
                </tbody>
                <tfoot>
                  <tr>
                    <td><b>TOTAL RECEITAS</b></td>
                    <td class="text-right num"><b>${FinanceEngine.formatBRL(s.revenuesTotal)}</b></td>
                    <td></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <h3 class="card-title">Fechamento do Seu Orçamento</h3>
            </div>
            <div class="formula-box">
              <div class="formula-line"><span>(+) Receitas Totais</span><b class="num kpi-positive">${FinanceEngine.formatBRL(s.revenuesTotal)}</b></div>
              <div class="formula-line"><span>(&minus;) Seu Nubank (Compras + Lucas Uber)</span><b class="num">${FinanceEngine.formatBRL(s.ownerNubank)}</b></div>
              <div class="formula-line"><span>(&minus;) Seu Inter</span><b class="num">${FinanceEngine.formatBRL(s.ownerInter)}</b></div>
              <div class="formula-line"><span>(&minus;) Despesas Fixas / Pessoais</span><b class="num">${FinanceEngine.formatBRL(s.personalExpensesTotal)}</b></div>
              <div class="formula-line formula-total">
                <span>(=) SALDO / O QUE SOBRA</span>
                <span class="num ${s.balance >= 0 ? "kpi-positive" : "kpi-negative"}">${s.balance >= 0 ? "+" : ""}${FinanceEngine.formatBRL(s.balance)}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    $$("[data-exp-paid]", view).forEach(cb => {
      cb.onchange = () => {
        const exp = m.personalExpenses.find(e => e.id === cb.dataset.expPaid);
        if (exp) { exp.paid = cb.checked; scheduleSave(); renderAll(); }
      };
    });
    $("#btnAddExp", view).onclick = () => openExpenseModal(null);
    $$("[data-edit-exp]", view).forEach(b => {
      b.onclick = () => openExpenseModal(m.personalExpenses.find(e => e.id === b.dataset.editExp));
    });
    $$("[data-del-exp]", view).forEach(b => {
      b.onclick = () => {
        m.personalExpenses = m.personalExpenses.filter(e => e.id !== b.dataset.delExp);
        scheduleSave();
        renderAll();
      };
    });
    $("#btnCopyPrevExp", view).onclick = () => {
      const ids = getSortedMonthIds();
      const prevId = ids[ids.indexOf(s.monthId) - 1];
      if (!prevId) return toast("Não há mês anterior para copiar.");
      const prev = db.months[prevId];
      m.personalExpenses = (prev.personalExpenses || []).map((e, i) => ({
        id: uid("exp"), name: e.name, amount: e.amount, expression: e.expression || "", paid: false, note: e.note || ""
      }));
      scheduleSave();
      renderAll();
      toast(`Despesas fixas copiadas de ${prev.label}!`);
    };

    $("#btnAddRev", view).onclick = () => openRevenueModal(null);
    $$("[data-edit-rev]", view).forEach(b => {
      b.onclick = () => openRevenueModal(m.revenues.find(r => r.id === b.dataset.editRev));
    });
    $$("[data-del-rev]", view).forEach(b => {
      b.onclick = () => {
        m.revenues = m.revenues.filter(r => r.id !== b.dataset.delRev);
        scheduleSave();
        renderAll();
      };
    });
  }

  /* ================= 5. QUEM ME DEVE ================= */
  function renderPeople(view, s) {
    const m = s.month;
    view.innerHTML = `
      <div class="kpi-grid" style="grid-template-columns:repeat(3,minmax(0,1fr));">
        <div class="kpi-card">
          <div class="kpi-label">Total de Terceiros</div>
          <div class="kpi-value num">${FinanceEngine.formatBRL(s.thirdPartyTotal)}</div>
          <div class="kpi-foot"><span>${s.thirdParties.length} pessoa(s) com saldo no mês</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Já Recebido</div>
          <div class="kpi-value num kpi-positive">${FinanceEngine.formatBRL(s.thirdPartyReceived)}</div>
          <div class="kpi-foot"><span>Marcado como pago ou parcial</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Falta Receber</div>
          <div class="kpi-value num ${s.thirdPartyPending > 0 ? "kpi-negative" : "kpi-positive"}">${FinanceEngine.formatBRL(s.thirdPartyPending)}</div>
          <div class="kpi-foot"><span>Pendente de acerto</span></div>
        </div>
      </div>

      <div class="toolbar">
        <h3 class="card-title">Cobrança Unificada (Nubank + Inter)</h3>
        <button class="btn btn-sm" id="btnAddAdj">+ Ajuste Manual em Pessoa</button>
      </div>

      <div class="debt-grid">
        ${s.thirdParties.length === 0
          ? `<div class="card empty-state" style="grid-column:1/-1;">Ninguém deve nada neste mês.</div>`
          : s.thirdParties.map(r => {
              const isPaid = r.paymentStatus === "paid";
              const isPartial = r.paymentStatus === "partial";
              return `<div class="debt-card ${isPaid ? "is-paid" : ""}">
                <div class="debt-head">
                  <div class="debt-name">
                    <span class="person-dot" style="width:11px;height:11px;background:${esc(r.person.color)}"></span>
                    ${esc(r.person.name)}
                  </div>
                  <select data-pay-status="${esc(r.person.id)}" style="padding:4px 8px;font-size:0.78rem;font-weight:700;">
                    <option value="pending" ${r.paymentStatus === "pending" ? "selected" : ""}>Pendente</option>
                    <option value="partial" ${isPartial ? "selected" : ""}>Parcial</option>
                    <option value="paid" ${isPaid ? "selected" : ""}>Pago</option>
                  </select>
                </div>

                <div class="debt-total num">${FinanceEngine.formatBRL(r.grandTotal)}</div>

                ${isPartial ? `<div class="form-row">
                  <label>Valor já recebido (falta ${FinanceEngine.formatBRL(r.remainingToReceive)}):</label>
                  <input type="text" class="num" data-pay-partial="${esc(r.person.id)}" value="${String(r.paidAmount).replace(".", ",")}" />
                </div>` : ""}

                <div class="debt-rows">
                  ${r.nubankItemsTotal > 0 ? `<div class="debt-row"><span>Nubank (itens)</span><b class="num">${FinanceEngine.formatBRL(r.nubankItemsTotal)}</b></div>` : ""}
                  ${r.nubankDedicatedTotal > 0 ? `<div class="debt-row"><span>Nubank (cartão dedicado)</span><b class="num">${FinanceEngine.formatBRL(r.nubankDedicatedTotal)}</b></div>` : ""}
                  ${r.nubankAdjustmentsTotal !== 0 ? `<div class="debt-row"><span>Ajustes manuais</span><b class="num">${FinanceEngine.formatBRL(r.nubankAdjustmentsTotal)}</b></div>` : ""}
                  ${r.interTotal > 0 ? `<div class="debt-row"><span>Fatura Inter</span><b class="num">${FinanceEngine.formatBRL(r.interTotal)}</b></div>` : ""}
                </div>

                <div class="debt-actions">
                  <button class="btn btn-green btn-xs" data-wa-person="${esc(r.person.id)}">Copiar WhatsApp</button>
                  <button class="btn btn-xs" data-detail-person="${esc(r.person.id)}">Ver Itens (${r.nubankItems.length + r.nubankDedicatedCards.length + r.interItems.length})</button>
                  ${!isPaid ? `<button class="btn btn-xs" data-mark-paid="${esc(r.person.id)}">Marcar Pago</button>` : ""}
                </div>
              </div>`;
            }).join("")}
      </div>
    `;

    $$("[data-pay-status]", view).forEach(sel => {
      sel.onchange = () => {
        const pid = sel.dataset.payStatus;
        if (!m.payments) m.payments = {};
        const prev = m.payments[pid] || {};
        m.payments[pid] = { status: sel.value, paidAmount: sel.value === "partial" ? (prev.paidAmount || 0) : undefined, note: prev.note || "" };
        scheduleSave();
        renderAll();
      };
    });
    $$("[data-pay-partial]", view).forEach(inp => {
      inp.onchange = () => {
        const pid = inp.dataset.payPartial;
        const ev = FinanceEngine.evalExpression(inp.value);
        if (!ev.ok) return toast("Valor inválido.");
        if (!m.payments) m.payments = {};
        m.payments[pid] = { ...(m.payments[pid] || {}), status: "partial", paidAmount: ev.value };
        scheduleSave();
        renderAll();
      };
    });
    $$("[data-mark-paid]", view).forEach(btn => {
      btn.onclick = () => {
        const pid = btn.dataset.markPaid;
        if (!m.payments) m.payments = {};
        m.payments[pid] = { status: "paid", note: `Pago em ${new Date().toLocaleDateString("pt-BR")}` };
        scheduleSave();
        renderAll();
        toast(`${getPerson(pid).name} marcado(a) como Pago!`);
      };
    });
    $$("[data-wa-person]", view).forEach(btn => {
      btn.onclick = () => copyWhatsApp(s, btn.dataset.waPerson);
    });
    $$("[data-detail-person]", view).forEach(btn => {
      btn.onclick = () => openPersonDetailModal(s, btn.dataset.detailPerson);
    });
    $("#btnAddAdj", view).onclick = () => openAdjustmentModal();
  }

  /* ================= 6. PARCELAS & PROJEÇÃO ================= */
  function renderInstallments(view, s) {
    const proj = FinanceEngine.computeInstallmentProjections(db, s.monthId, 6);
    const totalRemaining = FinanceEngine.round2(proj.active.reduce((a, b) => a + b.remainingValue, 0));
    const currentMonthInstTotal = FinanceEngine.round2(proj.active.reduce((a, b) => a + b.tx.amount, 0));
    const currentMonthOwnerInst = FinanceEngine.round2(proj.active.reduce((a, b) => a + b.ownerShare, 0));

    const maxBar = Math.max(100, ...proj.timeline.map(t => t.total));

    view.innerHTML = `
      <div class="kpi-grid" style="grid-template-columns:repeat(3,minmax(0,1fr));">
        <div class="kpi-card">
          <div class="kpi-label">Parcelas Ativas Neste Mês</div>
          <div class="kpi-value num">${FinanceEngine.formatBRL(currentMonthInstTotal)}</div>
          <div class="kpi-foot"><span>${proj.active.length} compras parceladas</span><span>Sua parte: <b>${FinanceEngine.formatBRL(currentMonthOwnerInst)}</b></span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Saldo Futuro das Parcelas</div>
          <div class="kpi-value num">${FinanceEngine.formatBRL(totalRemaining)}</div>
          <div class="kpi-foot"><span>Soma de todas as parcelas restantes</span></div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Próximo Mês Já Comprometido</div>
          <div class="kpi-value num kpi-nu">${FinanceEngine.formatBRL(proj.timeline[0] ? proj.timeline[0].ownerTotal : 0)}</div>
          <div class="kpi-foot"><span>Total fatura (c/ terceiros): ${FinanceEngine.formatBRL(proj.timeline[0] ? proj.timeline[0].total : 0)}</span></div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Projeção dos Próximos 6 Meses (Parcelas Atuais)</h3>
          <span class="card-sub">Mostra o alívio progressivo conforme as parcelas terminam</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Mês Futuro</th><th>Parcelas Ativas</th><th class="text-right">Sua Parte</th><th class="text-right">Terceiros</th><th class="text-right">Total Comprometido</th><th style="width:220px;">Visual</th></tr>
            </thead>
            <tbody>
              ${proj.timeline.map(t => {
                const wOwner = (t.ownerTotal / maxBar) * 100;
                const wOthers = (t.othersTotal / maxBar) * 100;
                return `<tr>
                  <td><b>${esc(t.label)}</b></td>
                  <td>${t.count} parcela(s)</td>
                  <td class="text-right num"><b>${FinanceEngine.formatBRL(t.ownerTotal)}</b></td>
                  <td class="text-right num">${FinanceEngine.formatBRL(t.othersTotal)}</td>
                  <td class="text-right num">${FinanceEngine.formatBRL(t.total)}</td>
                  <td>
                    <div class="stacked-bar" style="margin:0;height:12px;">
                      <div class="stacked-seg" style="width:${wOwner}%;background:var(--nu);" title="Sua parte"></div>
                      <div class="stacked-seg" style="width:${wOthers}%;background:var(--in);" title="Terceiros"></div>
                    </div>
                  </td>
                </tr>`;
              }).join("")}
            </tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Detalhamento das Parcelas em ${esc(s.month.label)}</h3>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Compra</th><th>Progresso</th><th class="text-right">Valor/Mês</th><th class="text-right">Falta Quitar</th><th>Quem Divide</th></tr>
            </thead>
            <tbody>
              ${proj.active.length === 0
                ? `<tr><td colspan="5" class="empty-state">Nenhuma compra parcelada detectada neste mês.</td></tr>`
                : proj.active.map(item => {
                    const pct = Math.round((item.current / item.total) * 100);
                    const chips = (item.tx.splits || []).map(sp => {
                      const p = getPerson(sp.personId);
                      return `<span class="person-chip"><span class="person-dot" style="background:${esc(p.color)}"></span>${esc(p.name)} ${FinanceEngine.formatBRL(sp.amount)}</span>`;
                    }).join("");
                    return `<tr>
                      <td><b>${esc(item.tx.title)}</b></td>
                      <td style="min-width:130px;">
                        <div style="display:flex;justify-content:space-between;font-size:0.78rem;"><b>${item.current}/${item.total}</b><span>${item.remaining === 0 ? "Última!" : `Faltam ${item.remaining}`}</span></div>
                        <div class="progress-track" style="margin-top:4px;"><div class="progress-fill" style="width:${pct}%;background:${item.remaining === 0 ? "var(--green)" : "var(--nu)"}"></div></div>
                      </td>
                      <td class="text-right num"><b>${FinanceEngine.formatBRL(item.tx.amount)}</b></td>
                      <td class="text-right num">${FinanceEngine.formatBRL(item.remainingValue)}</td>
                      <td>${chips || `<span class="badge badge-amber">Sem dono</span>`}</td>
                    </tr>`;
                  }).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  /* ================= 7. HISTÓRICO & REGRAS ================= */
  function renderHistory(view, currentSummary) {
    const ids = getSortedMonthIds();
    const summaries = ids.map(id => FinanceEngine.computeMonthSummary(db, id));

    // Build SVG Bar Chart (Revenues vs Owner Expenses)
    const chartW = Math.max(640, summaries.length * 88);
    const chartH = 230;
    const padL = 56, padR = 16, padT = 20, padB = 42;
    const plotW = chartW - padL - padR;
    const plotH = chartH - padT - padB;
    const maxVal = Math.max(1000, ...summaries.map(x => Math.max(x.revenuesTotal, x.ownerGrandExpense)));
    const stepX = plotW / Math.max(1, summaries.length);

    let barsSvg = "";
    summaries.forEach((x, idx) => {
      const cx = padL + idx * stepX + stepX / 2;
      const revH = (x.revenuesTotal / maxVal) * plotH;
      const expH = (x.ownerGrandExpense / maxVal) * plotH;
      const bw = Math.min(22, stepX * 0.3);
      const isCur = x.monthId === currentSummary.monthId;

      barsSvg += `
        <g>
          ${isCur ? `<rect x="${cx - bw - 6}" y="${padT}" width="${bw * 2 + 12}" height="${plotH}" rx="6" fill="var(--nu-soft)" opacity="0.55" />` : ""}
          <rect x="${cx - bw - 2}" y="${padT + plotH - revH}" width="${bw}" height="${revH}" rx="4" fill="var(--green)">
            <title>${esc(x.month.label)} — Receita: ${FinanceEngine.formatBRL(x.revenuesTotal)}</title>
          </rect>
          <rect x="${cx + 2}" y="${padT + plotH - expH}" width="${bw}" height="${expH}" rx="4" fill="${x.balance < 0 && x.revenuesTotal > 0 ? "var(--red)" : "var(--nu)"}">
            <title>${esc(x.month.label)} — Sua Despesa: ${FinanceEngine.formatBRL(x.ownerGrandExpense)}</title>
          </rect>
          <text x="${cx}" y="${chartH - 18}" text-anchor="middle" font-size="11" fill="var(--text-muted)" font-weight="${isCur ? "700" : "500"}">${esc(x.monthId.slice(5) + "/" + x.monthId.slice(2, 4))}</text>
        </g>
      `;
    });

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map(f => {
      const val = Math.round(maxVal * f);
      const y = padT + plotH - f * plotH;
      return `
        <line x1="${padL}" y1="${y}" x2="${chartW - padR}" y2="${y}" stroke="var(--border)" stroke-dasharray="3,3" />
        <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--text-muted)">${(val / 1000).toFixed(1)}k</text>
      `;
    }).join("");

    view.innerHTML = `
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Evolução Mensal — Receitas vs Sua Despesa Total</h3>
            <span class="card-sub">Verde = Receitas &nbsp;|&nbsp; Roxo = Sua Despesa (dentro da renda) &nbsp;|&nbsp; Vermelho = Despesa acima da renda</span>
          </div>
        </div>
        <div class="chart-wrap">
          <svg class="chart-svg" viewBox="0 0 ${chartW} ${chartH}" style="max-height:260px;">
            ${yTicks}
            ${barsSvg}
          </svg>
        </div>

        <div class="table-wrap" style="margin-top:12px;">
          <table>
            <thead>
              <tr>
                <th>Mês</th>
                <th class="text-right">Receitas</th>
                <th class="text-right">Seu Nubank</th>
                <th class="text-right">Seu Inter</th>
                <th class="text-right">Fixas</th>
                <th class="text-right">Despesa Total</th>
                <th class="text-right">Saldo</th>
                <th class="text-right">Terceiros</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${summaries.slice().reverse().map(x => `<tr>
                <td><b>${esc(x.month.label)}</b></td>
                <td class="text-right num">${x.revenuesTotal > 0 ? FinanceEngine.formatBRL(x.revenuesTotal) : "—"}</td>
                <td class="text-right num">${FinanceEngine.formatBRL(x.ownerNubank)}</td>
                <td class="text-right num">${FinanceEngine.formatBRL(x.ownerInter)}</td>
                <td class="text-right num">${FinanceEngine.formatBRL(x.personalExpensesTotal)}</td>
                <td class="text-right num"><b>${FinanceEngine.formatBRL(x.ownerGrandExpense)}</b></td>
                <td class="text-right num ${x.revenuesTotal > 0 ? (x.balance >= 0 ? "kpi-positive" : "kpi-negative") : ""}"><b>${x.revenuesTotal > 0 ? (x.balance >= 0 ? "+" : "") + FinanceEngine.formatBRL(x.balance) : "—"}</b></td>
                <td class="text-right num">${FinanceEngine.formatBRL(x.thirdPartyTotal)}</td>
                <td class="text-right"><button class="btn btn-xs" data-jump-month="${esc(x.monthId)}">Abrir</button></td>
              </tr>`).join("")}
            </tbody>
          </table>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Regras Automáticas de Rateio</h3>
            <button class="btn btn-primary btn-sm" id="btnAddRule">+ Nova Regra</button>
          </div>
          <div class="card-sub" style="margin-bottom:10px;">Aplicadas automaticamente ao importar CSVs (ex.: assinaturas e parcelas recorrentes).</div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Palavra-chave</th><th>Regra</th><th></th></tr></thead>
              <tbody>
                ${(db.splitRules || []).map(r => `<tr>
                  <td><code>${esc(r.match)}</code></td>
                  <td>${esc(r.label || r.mode)}</td>
                  <td class="text-right"><button class="btn btn-xs btn-danger" data-del-rule="${esc(r.id)}">&times;</button></td>
                </tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Pessoas Cadastradas</h3>
            <button class="btn btn-sm" id="btnAddPerson">+ Pessoa</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Nome</th><th>Papel</th><th class="text-right">Status</th></tr></thead>
              <tbody>
                ${(db.people || []).map(p => `<tr>
                  <td><span class="person-chip"><span class="person-dot" style="background:${esc(p.color)}"></span>${esc(p.name)}</span></td>
                  <td>${p.isOwner ? `<span class="badge badge-nu">Titular</span>` : "Terceiro"}</td>
                  <td class="text-right">
                    ${!p.isOwner ? `<button class="btn btn-xs" data-toggle-person="${esc(p.id)}">${p.active ? "Ativa" : "Inativa"}</button>` : "—"}
                  </td>
                </tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    $$("[data-jump-month]", view).forEach(b => {
      b.onclick = () => { activeTab = "dashboard"; switchMonth(b.dataset.jumpMonth); };
    });
    $$("[data-del-rule]", view).forEach(b => {
      b.onclick = () => {
        db.splitRules = db.splitRules.filter(r => r.id !== b.dataset.delRule);
        scheduleSave();
        renderAll();
      };
    });
    $("#btnAddRule", view).onclick = () => openNewRuleModal();
    $("#btnAddPerson", view).onclick = () => openNewPersonModal();
    $$("[data-toggle-person]", view).forEach(b => {
      b.onclick = () => {
        const p = db.people.find(x => x.id === b.dataset.togglePerson);
        if (p) { p.active = !p.active; scheduleSave(); renderAll(); }
      };
    });
  }

  /* ================= MODALS ================= */

  function openSplitTxModal(txId) {
    const m = db.months[getActiveMonthId()];
    const tx = m.nubankTransactions.find(t => t.id === txId);
    if (!tx) return;

    const currentMap = {};
    (tx.splits || []).forEach(s => { currentMap[s.personId] = s.amount; });

    const people = db.people.filter(p => p.active || currentMap[p.id]);

    openModal({
      title: `Ratear — ${tx.title}`,
      bodyHtml: `
        <div class="alert alert-info" style="margin-bottom:0;">
          <div>
            <b>${esc(tx.title)}</b> (${FinanceEngine.formatDateBR(tx.date)})<br/>
            Valor total da compra: <b class="num">${FinanceEngine.formatBRL(tx.amount)}</b>
          </div>
        </div>

        <div class="form-row">
          <label>Atribuição rápida (100% para uma pessoa):</label>
          <div class="toolbar-group">
            ${people.map(p => `<button class="btn btn-xs" data-quick-100="${esc(p.id)}" type="button"><span class="person-dot" style="background:${esc(p.color)}"></span>${esc(p.name)}</button>`).join("")}
          </div>
        </div>

        <div class="form-row">
          <label>Divisão personalizada (marque quem divide ou digite o valor exato / expressão):</label>
          <div style="display:flex;flex-direction:column;gap:6px;" id="splitRowsWrap">
            ${people.map(p => {
              const val = currentMap[p.id] || 0;
              return `<div class="split-person-row">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin:0;color:var(--text);">
                  <input type="checkbox" data-sp-check="${esc(p.id)}" ${val > 0 ? "checked" : ""} />
                  <span class="person-dot" style="background:${esc(p.color)}"></span>
                  <b>${esc(p.name)}</b>
                </label>
                <input type="text" class="num" data-sp-val="${esc(p.id)}" value="${val > 0 ? String(val).replace(".", ",") : ""}" placeholder="0,00" />
                <button class="btn btn-xs" type="button" data-sp-rest="${esc(p.id)}" title="Colocar o restante aqui">Resto</button>
              </div>`;
            }).join("")}
          </div>
          <div class="toolbar" style="margin-top:8px;margin-bottom:0;">
            <button class="btn btn-xs" type="button" id="btnSplitEqual">Dividir igualmente entre marcados</button>
            <span id="splitBalanceHint" class="badge badge-gray num"></span>
          </div>
        </div>

        <div class="form-row">
          <label>Observação (opcional):</label>
          <input type="text" id="txNoteInput" value="${esc(tx.note || "")}" placeholder="Ex: presente, parcelamento direto..." />
        </div>

        <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;cursor:pointer;">
          <input type="checkbox" id="chkSaveRule" />
          <span>Salvar este rateio como <b>Regra Automática</b> para compras futuras com este nome</span>
        </label>
      `,
      footerHtml: `
        <button class="btn btn-sm" id="btnMarkPool" type="button">Colocar no Pool Uber/99</button>
        <button class="btn btn-sm" id="btnCancelModal" type="button">Cancelar</button>
        <button class="btn btn-primary btn-sm" id="btnSaveSplit" type="button">Salvar Rateio</button>
      `,
      onMount(card) {
        function readInputs() {
          const out = [];
          $$("[data-sp-val]", card).forEach(inp => {
            const ev = FinanceEngine.evalExpression(inp.value);
            if (ev.ok && ev.value > 0) {
              out.push({ personId: inp.dataset.spVal, amount: ev.value });
            }
          });
          return out;
        }

        function refreshHint() {
          const sp = readInputs();
          const sum = FinanceEngine.round2(sp.reduce((a, b) => a + b.amount, 0));
          const diff = FinanceEngine.round2(tx.amount - sum);
          const hint = $("#splitBalanceHint", card);
          if (Math.abs(diff) <= 0.02) {
            hint.className = "badge badge-green num";
            hint.textContent = `Fechado: ${FinanceEngine.formatBRL(sum)}`;
          } else if (diff > 0) {
            hint.className = "badge badge-amber num";
            hint.textContent = `Falta distribuir: ${FinanceEngine.formatBRL(diff)}`;
          } else {
            hint.className = "badge badge-red num";
            hint.textContent = `Excedeu: ${FinanceEngine.formatBRL(Math.abs(diff))}`;
          }
        }

        refreshHint();

        $$("[data-sp-val]", card).forEach(inp => {
          inp.oninput = () => {
            const cb = $(`[data-sp-check="${inp.dataset.spVal}"]`, card);
            if (cb) cb.checked = inp.value.trim() !== "" && inp.value.trim() !== "0";
            refreshHint();
          };
        });

        $$("[data-quick-100]", card).forEach(b => {
          b.onclick = () => {
            const pid = b.dataset.quick100;
            $$("[data-sp-val]", card).forEach(inp => {
              const match = inp.dataset.spVal === pid;
              inp.value = match ? String(tx.amount).replace(".", ",") : "";
              const cb = $(`[data-sp-check="${inp.dataset.spVal}"]`, card);
              if (cb) cb.checked = match;
            });
            refreshHint();
          };
        });

        $$("[data-sp-rest]", card).forEach(b => {
          b.onclick = () => {
            const pid = b.dataset.spRest;
            let otherSum = 0;
            $$("[data-sp-val]", card).forEach(inp => {
              if (inp.dataset.spVal !== pid) {
                const ev = FinanceEngine.evalExpression(inp.value);
                if (ev.ok && ev.value > 0) otherSum += ev.value;
              }
            });
            const rest = FinanceEngine.round2(Math.max(0, tx.amount - otherSum));
            const target = $(`[data-sp-val="${pid}"]`, card);
            if (target) {
              target.value = rest > 0 ? String(rest).replace(".", ",") : "";
              const cb = $(`[data-sp-check="${pid}"]`, card);
              if (cb) cb.checked = rest > 0;
            }
            refreshHint();
          };
        });

        $("#btnSplitEqual", card).onclick = () => {
          const checked = $$("[data-sp-check]:checked", card).map(c => c.dataset.spCheck);
          if (checked.length === 0) return toast("Marque pelo menos 1 pessoa.");
          const base = Math.floor((tx.amount * 100) / checked.length) / 100;
          const rem = FinanceEngine.round2(tx.amount - base * checked.length);
          $$("[data-sp-val]", card).forEach(inp => {
            const idx = checked.indexOf(inp.dataset.spVal);
            if (idx >= 0) {
              const val = idx === 0 ? FinanceEngine.round2(base + rem) : base;
              inp.value = String(val).replace(".", ",");
            } else {
              inp.value = "";
            }
          });
          refreshHint();
        };

        $("#btnMarkPool", card).onclick = () => {
          tx.splits = [];
          tx.status = "uber_pool";
          tx.note = $("#txNoteInput", card).value.trim();
          scheduleSave();
          closeModal();
          renderAll();
        };

        $("#btnCancelModal", card).onclick = closeModal;

        $("#btnSaveSplit", card).onclick = () => {
          const splits = readInputs();
          tx.splits = splits;
          tx.status = splits.length > 0 ? "assigned" : "unassigned";
          tx.note = $("#txNoteInput", card).value.trim();

          if ($("#chkSaveRule", card).checked && splits.length > 0) {
            const baseName = tx.title.replace(/\s*-\s*Parcela\s*\d+\/\d+/i, "").trim();
            const isEqual = splits.every(sp => Math.abs(sp.amount - splits[0].amount) <= 0.02);
            if (isEqual) {
              db.splitRules.push({
                id: uid("rule"),
                match: baseName,
                mode: "equal",
                personIds: splits.map(s => s.personId),
                label: `${baseName} (${splits.map(s => getPerson(s.personId).name).join(" + ")})`
              });
            } else {
              const ownerId = (db.people.find(p => p.isOwner) || db.people[0]).id;
              const others = splits.filter(s => s.personId !== ownerId);
              db.splitRules.push({
                id: uid("rule"),
                match: baseName,
                mode: "fixed_remainder",
                remainderPersonId: ownerId,
                shares: others,
                label: `${baseName} (rateio fixo + resto ${getPerson(ownerId).name})`
              });
            }
            toast("Regra automática salva!");
          }

          scheduleSave();
          closeModal();
          renderAll();
        };
      }
    });
  }

  function openVCardModal(month, cardId) {
    const existing = cardId ? month.nubankCards.find(c => c.id === cardId) : null;
    openModal({
      title: existing ? `Configurar Cartão — ${existing.name}` : "Adicionar Cartão Nubank",
      bodyHtml: `
        <div class="form-row">
          <label>Nome do Cartão (ex: Lucas Uber, Carol uber, Virtual, Físico)</label>
          <input type="text" id="vcName" value="${esc(existing ? existing.name : "")}" />
        </div>
        <div class="form-row">
          <label>Valor na Fatura (aceita soma, ex: 50,44+75,3)</label>
          <input type="text" id="vcAmt" class="num" value="${existing ? String(existing.amount).replace(".", ",") : "0"}" />
        </div>
        <div class="form-row">
          <label>Somar automaticamente na conta de uma pessoa? (use para cartões dedicados como Uber/99)</label>
          <select id="vcPerson">
            <option value="">Não — apenas controle informativo (compras já rateadas na lista)</option>
            ${db.people.map(p => `<option value="${esc(p.id)}" ${existing && existing.dedicatedPersonId === p.id ? "selected" : ""}>Sim — somar automaticamente para ${esc(p.name)}</option>`).join("")}
          </select>
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;">
          <input type="checkbox" id="vcPool" ${existing && existing.isUberPool ? "checked" : ""} />
          <span>Este cartão faz parte do Pool de corridas Uber/99</span>
        </label>
      `,
      footerHtml: `
        ${existing ? `<button class="btn btn-danger btn-sm" id="vcDel" type="button">Excluir</button>` : ""}
        <button class="btn btn-sm" id="vcCancel" type="button">Cancelar</button>
        <button class="btn btn-primary btn-sm" id="vcSave" type="button">Salvar</button>
      `,
      onMount(card) {
        $("#vcCancel", card).onclick = closeModal;
        if (existing) {
          $("#vcDel", card).onclick = () => {
            month.nubankCards = month.nubankCards.filter(c => c.id !== existing.id);
            scheduleSave(); closeModal(); renderAll();
          };
        }
        $("#vcSave", card).onclick = () => {
          const name = $("#vcName", card).value.trim();
          const ev = FinanceEngine.evalExpression($("#vcAmt", card).value);
          if (!name || !ev.ok) return toast("Preencha nome e valor válido.");
          const ded = $("#vcPerson", card).value || null;
          const pool = $("#vcPool", card).checked;
          if (existing) {
            existing.name = name; existing.amount = ev.value; existing.dedicatedPersonId = ded; existing.isUberPool = pool;
          } else {
            month.nubankCards.push({ id: uid("nc"), name, amount: ev.value, dedicatedPersonId: ded, isUberPool: pool });
          }
          scheduleSave(); closeModal(); renderAll();
        };
      }
    });
  }

  function openAddNubankTxModal() {
    const m = db.months[getActiveMonthId()];
    const today = `${m.id}-01`;
    openModal({
      title: "Lançar Compra Manual no Nubank",
      bodyHtml: `
        <div class="form-grid-2">
          <div class="form-row"><label>Data</label><input type="date" id="ntDate" value="${today}" /></div>
          <div class="form-row"><label>Valor (R$)</label><input type="text" id="ntAmt" class="num" placeholder="0,00" /></div>
        </div>
        <div class="form-row"><label>Descrição (inclua "Parcela 1/3" se parcelada)</label><input type="text" id="ntTitle" placeholder="Ex: Amazon - Parcela 1/3" /></div>
        <div class="form-row">
          <label>Atribuir 100% para (você pode dividir depois clicando em Ratear)</label>
          <select id="ntPerson">
            <option value="">Deixar sem dono / aplicar regra</option>
            ${db.people.filter(p => p.active).map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}
          </select>
        </div>
      `,
      footerHtml: `
        <button class="btn btn-sm" id="ntCancel" type="button">Cancelar</button>
        <button class="btn btn-primary btn-sm" id="ntSave" type="button">Adicionar</button>
      `,
      onMount(card) {
        $("#ntCancel", card).onclick = closeModal;
        $("#ntSave", card).onclick = () => {
          const title = $("#ntTitle", card).value.trim();
          const ev = FinanceEngine.evalExpression($("#ntAmt", card).value);
          if (!title || !ev.ok || ev.value <= 0) return toast("Informe descrição e valor válido.");
          const pid = $("#ntPerson", card).value;
          const splits = pid ? [{ personId: pid, amount: ev.value }] : (FinanceEngine.applySplitRule({ title, amount: ev.value }, db.splitRules) || []);
          m.nubankTransactions.unshift({
            id: uid("tx"),
            date: $("#ntDate", card).value,
            title,
            amount: ev.value,
            installment: FinanceEngine.extractInstallment(title),
            status: splits.length > 0 ? "assigned" : "unassigned",
            splits,
            note: ""
          });
          scheduleSave(); closeModal(); renderAll();
          toast("Compra adicionada!");
        };
      }
    });
  }

  function openInterModal(mode, existing) {
    const m = db.months[getActiveMonthId()];
    const curPid = existing && existing.splits && existing.splits[0] ? existing.splits[0].personId : "lucas";
    openModal({
      title: existing ? "Editar Lançamento Inter" : (mode === "summary" ? "Novo Resumo Inter por Pessoa" : "Novo Item Detalhado Inter"),
      bodyHtml: `
        <div class="form-grid-2">
          <div class="form-row">
            <label>Pessoa / Destino</label>
            <select id="inPerson">
              ${db.people.filter(p => p.active || p.id === curPid).map(p => `<option value="${esc(p.id)}" ${p.id === curPid ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
            </select>
          </div>
          <div class="form-row">
            <label>Data</label>
            <input type="date" id="inDate" value="${existing ? existing.date : `${m.id}-01`}" />
          </div>
        </div>
        <div class="form-row">
          <label>Descrição</label>
          <input type="text" id="inTitle" value="${esc(existing ? existing.title : (mode === "summary" ? "Inter — Lucas" : ""))}" placeholder="Ex: Inter — Carol ou Mercado Livre" />
        </div>
        <div class="form-row">
          <label>Valor ou Expressão de Soma (ex: <code>18,3+55,66+49,99</code>)</label>
          <input type="text" id="inExpr" class="num" value="${esc(existing ? (existing.expression || String(existing.amount).replace(".", ",")) : "")}" placeholder="Ex: 107+30+8,5" />
          <div class="card-sub" id="inEvalPreview">Total calculado: —</div>
        </div>
        <div class="form-row">
          <label>Observação (opcional)</label>
          <input type="text" id="inNote" value="${esc(existing ? existing.note || "" : "")}" />
        </div>
      `,
      footerHtml: `
        <button class="btn btn-sm" id="inCancel" type="button">Cancelar</button>
        <button class="btn btn-inter btn-sm" id="inSave" type="button">Salvar</button>
      `,
      onMount(card) {
        const exprEl = $("#inExpr", card);
        const prevEl = $("#inEvalPreview", card);
        const personEl = $("#inPerson", card);
        const titleEl = $("#inTitle", card);

        function updatePreview() {
          const ev = FinanceEngine.evalExpression(exprEl.value);
          prevEl.innerHTML = ev.ok
            ? `Total calculado: <b class="num">${FinanceEngine.formatBRL(ev.value)}</b>`
            : `<span style="color:var(--red)">Expressão inválida</span>`;
        }
        updatePreview();
        exprEl.oninput = updatePreview;
        if (!existing && mode === "summary") {
          personEl.onchange = () => {
            titleEl.value = `Inter — ${getPerson(personEl.value).name}`;
          };
        }

        $("#inCancel", card).onclick = closeModal;
        $("#inSave", card).onclick = () => {
          const ev = FinanceEngine.evalExpression(exprEl.value);
          if (!ev.ok || ev.value <= 0) return toast("Informe um valor ou expressão válida.");
          const pid = personEl.value;
          const title = titleEl.value.trim() || `Inter — ${getPerson(pid).name}`;
          const exprRaw = exprEl.value.trim().replace(/^=/, "");
          if (existing) {
            existing.date = $("#inDate", card).value;
            existing.title = title;
            existing.expression = exprRaw.includes("+") || exprRaw.includes("-") || exprRaw.includes("*") || exprRaw.includes("/") ? exprRaw : "";
            existing.amount = ev.value;
            existing.splits = [{ personId: pid, amount: ev.value }];
            existing.note = $("#inNote", card).value.trim();
          } else {
            m.interEntries.push({
              id: uid("in"),
              date: $("#inDate", card).value,
              title,
              mode,
              expression: exprRaw.includes("+") || exprRaw.includes("-") || exprRaw.includes("*") || exprRaw.includes("/") ? exprRaw : "",
              amount: ev.value,
              splits: [{ personId: pid, amount: ev.value }],
              note: $("#inNote", card).value.trim()
            });
          }
          scheduleSave(); closeModal(); renderAll();
          toast("Lançamento do Inter salvo!");
        };
      }
    });
  }

  function openCsvImportModal(bank) {
    const m = db.months[getActiveMonthId()];
    let parsed = null;
    openModal({
      title: bank === "nubank" ? "Importar CSV da Fatura Nubank" : "Importar CSV da Fatura Inter",
      bodyHtml: `
        <div class="form-row">
          <label>Selecione o arquivo <code>.csv</code> exportado do app:</label>
          <input type="file" id="csvFileInput" accept=".csv,.txt" />
        </div>
        <div class="form-row">
          <label>Ou cole o conteúdo do CSV diretamente aqui:</label>
          <textarea id="csvPasteInput" rows="6" placeholder="date,title,amount&#10;2027-01-15,Disney Plus,69.90"></textarea>
        </div>
        <div id="csvPreviewBox" class="card-sub">Aguardando arquivo ou texto CSV...</div>
        <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;">
          <input type="checkbox" id="csvReplaceMode" />
          <span>Substituir lançamentos existentes deste cartão neste mês (desmarque para apenas adicionar os novos)</span>
        </label>
      `,
      footerHtml: `
        <button class="btn btn-sm" id="csvCancel" type="button">Cancelar</button>
        <button class="btn ${bank === "nubank" ? "btn-primary" : "btn-inter"} btn-sm" id="csvConfirm" type="button" disabled>Importar</button>
      `,
      onMount(card) {
        const pasteEl = $("#csvPasteInput", card);
        const fileEl = $("#csvFileInput", card);
        const prevBox = $("#csvPreviewBox", card);
        const confirmBtn = $("#csvConfirm", card);

        function parseNow(text) {
          parsed = FinanceEngine.parseBankCSV(text, bank, db.splitRules);
          if (parsed.items.length === 0) {
            prevBox.innerHTML = `<span style="color:var(--red)">Nenhuma compra válida detectada. Verifique o formato (date,title,amount).</span>`;
            confirmBtn.disabled = true;
            return;
          }
          const sum = FinanceEngine.round2(parsed.items.reduce((a, b) => a + b.amount, 0));
          const autoCnt = parsed.items.filter(i => i.status === "assigned").length;
          const poolCnt = parsed.items.filter(i => i.status === "uber_pool").length;
          prevBox.innerHTML = `
            <div class="alert alert-ok" style="margin:0;">
              <div>
                <b>${parsed.items.length} compra(s)</b> prontas para importar (Total: <b class="num">${FinanceEngine.formatBRL(sum)}</b>).<br/>
                • ${autoCnt} rateada(s) automaticamente pelas suas regras<br/>
                ${bank === "nubank" ? `• ${poolCnt} marcada(s) automaticamente como Pool Uber/99<br/>` : ""}
                • ${parsed.skippedPayments} linha(s) de pagamento/desconto ignorada(s) automaticamente
              </div>
            </div>`;
          confirmBtn.disabled = false;
        }

        fileEl.onchange = () => {
          const f = fileEl.files[0];
          if (!f) return;
          const reader = new FileReader();
          reader.onload = () => {
            pasteEl.value = reader.result;
            parseNow(reader.result);
          };
          reader.readAsText(f, "utf-8");
        };
        pasteEl.oninput = () => parseNow(pasteEl.value);
        $("#csvCancel", card).onclick = closeModal;

        confirmBtn.onclick = () => {
          if (!parsed || parsed.items.length === 0) return;
          const replace = $("#csvReplaceMode", card).checked;
          if (bank === "nubank") {
            if (replace) {
              m.nubankTransactions = parsed.items;
            } else {
              m.nubankTransactions = parsed.items.concat(m.nubankTransactions || []);
            }
          } else {
            const ownerId = (db.people.find(p => p.isOwner) || db.people[0]).id;
            const mapped = parsed.items.map(it => ({
              id: uid("in"),
              date: it.date,
              title: it.title,
              mode: "detailed",
              expression: "",
              amount: it.amount,
              splits: it.splits.length > 0 ? it.splits : [{ personId: ownerId, amount: it.amount }],
              note: it.note || "Importado via CSV"
            }));
            if (replace) m.interEntries = mapped;
            else m.interEntries = mapped.concat(m.interEntries || []);
          }
          scheduleSave(); closeModal(); renderAll();
          toast(`${parsed.items.length} lançamentos importados com sucesso!`);
        };
      }
    });
  }

  function openExpenseModal(existing) {
    const m = db.months[getActiveMonthId()];
    openModal({
      title: existing ? "Editar Despesa Fixa" : "Nova Despesa Fixa / Pessoal",
      bodyHtml: `
        <div class="form-row"><label>Nome (ex: Plano, Internet, Mãe, Feira, Energia)</label><input type="text" id="exName" value="${esc(existing ? existing.name : "")}" /></div>
        <div class="form-row"><label>Valor ou Soma (ex: <code>15+65+25</code>)</label><input type="text" id="exExpr" class="num" value="${esc(existing ? (existing.expression || String(existing.amount).replace(".", ",")) : "")}" /></div>
        <div class="form-row"><label>Observação</label><input type="text" id="exNote" value="${esc(existing ? existing.note || "" : "")}" /></div>
      `,
      footerHtml: `
        <button class="btn btn-sm" id="exCancel" type="button">Cancelar</button>
        <button class="btn btn-primary btn-sm" id="exSave" type="button">Salvar</button>
      `,
      onMount(card) {
        $("#exCancel", card).onclick = closeModal;
        $("#exSave", card).onclick = () => {
          const name = $("#exName", card).value.trim();
          const raw = $("#exExpr", card).value.trim().replace(/^=/, "");
          const ev = FinanceEngine.evalExpression(raw);
          if (!name || !ev.ok) return toast("Preencha nome e valor válido.");
          const hasExpr = /[+\-*/]/.test(raw);
          if (existing) {
            existing.name = name; existing.amount = ev.value; existing.expression = hasExpr ? raw : ""; existing.note = $("#exNote", card).value.trim();
          } else {
            m.personalExpenses.push({ id: uid("exp"), name, amount: ev.value, expression: hasExpr ? raw : "", paid: false, note: $("#exNote", card).value.trim() });
          }
          scheduleSave(); closeModal(); renderAll();
        };
      }
    });
  }

  function openRevenueModal(existing) {
    const m = db.months[getActiveMonthId()];
    openModal({
      title: existing ? "Editar Receita" : "Nova Receita",
      bodyHtml: `
        <div class="form-row"><label>Fonte (ex: Salário, VT, Freela)</label><input type="text" id="rvName" value="${esc(existing ? existing.name : "")}" /></div>
        <div class="form-row"><label>Valor (R$)</label><input type="text" id="rvAmt" class="num" value="${existing ? String(existing.amount).replace(".", ",") : ""}" /></div>
      `,
      footerHtml: `
        <button class="btn btn-sm" id="rvCancel" type="button">Cancelar</button>
        <button class="btn btn-green btn-sm" id="rvSave" type="button">Salvar</button>
      `,
      onMount(card) {
        $("#rvCancel", card).onclick = closeModal;
        $("#rvSave", card).onclick = () => {
          const name = $("#rvName", card).value.trim();
          const ev = FinanceEngine.evalExpression($("#rvAmt", card).value);
          if (!name || !ev.ok) return toast("Preencha fonte e valor válido.");
          if (existing) { existing.name = name; existing.amount = ev.value; }
          else { m.revenues.push({ id: uid("rev"), name, amount: ev.value }); }
          scheduleSave(); closeModal(); renderAll();
        };
      }
    });
  }

  function openAdjustmentModal() {
    const m = db.months[getActiveMonthId()];
    openModal({
      title: "Adicionar Ajuste Manual",
      bodyHtml: `
        <div class="form-grid-2">
          <div class="form-row">
            <label>Pessoa</label>
            <select id="adjPerson">${db.people.filter(p => p.active).map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</select>
          </div>
          <div class="form-row">
            <label>Cartão</label>
            <select id="adjCard"><option value="nubank">Nubank</option><option value="inter">Inter</option></select>
          </div>
        </div>
        <div class="form-row"><label>Valor (positivo para cobrar, negativo para abater)</label><input type="text" id="adjAmt" class="num" placeholder="Ex: 10 ou -15,50" /></div>
        <div class="form-row"><label>Motivo</label><input type="text" id="adjNote" placeholder="Ex: Diferença mês anterior" /></div>
      `,
      footerHtml: `
        <button class="btn btn-sm" id="adjCancel" type="button">Cancelar</button>
        <button class="btn btn-primary btn-sm" id="adjSave" type="button">Salvar</button>
      `,
      onMount(card) {
        $("#adjCancel", card).onclick = closeModal;
        $("#adjSave", card).onclick = () => {
          const ev = FinanceEngine.evalExpression($("#adjAmt", card).value);
          if (!ev.ok || ev.value === 0) return toast("Informe um valor diferente de zero.");
          if (!m.personAdjustments) m.personAdjustments = [];
          m.personAdjustments.push({
            id: uid("adj"),
            personId: $("#adjPerson", card).value,
            card: $("#adjCard", card).value,
            amount: ev.value,
            note: $("#adjNote", card).value.trim() || "Ajuste manual"
          });
          scheduleSave(); closeModal(); renderAll();
        };
      }
    });
  }

  function openPersonDetailModal(s, personId) {
    const row = s.peopleMap[personId];
    if (!row) return;
    const waText = FinanceEngine.buildWhatsAppMessage(s, personId);
    openModal({
      title: `Extrato de ${row.person.name} — ${s.month.label}`,
      bodyHtml: `
        <div class="formula-box">
          ${row.nubankDedicatedCards.map(dc => `<div class="formula-line"><span>🟣 Cartão ${esc(dc.name)}</span><b class="num">${FinanceEngine.formatBRL(dc.amount)}</b></div>`).join("")}
          ${row.nubankItems.map(it => `<div class="formula-line"><span>🟣 ${esc(it.tx.title)} (${FinanceEngine.formatDateBR(it.tx.date)})</span><b class="num">${FinanceEngine.formatBRL(it.amount)}</b></div>`).join("")}
          ${row.nubankAdjustments.map(adj => `<div class="formula-line"><span>🟣 ${esc(adj.note)}</span><b class="num">${FinanceEngine.formatBRL(adj.amount)}</b></div>`).join("")}
          ${row.interItems.map(it => `<div class="formula-line"><span>🟠 ${esc(it.entry.title)} ${it.entry.expression ? `(${esc(it.entry.expression)})` : ""}</span><b class="num">${FinanceEngine.formatBRL(it.amount)}</b></div>`).join("")}
          <div class="formula-line formula-total"><span>TOTAL</span><span class="num">${FinanceEngine.formatBRL(row.grandTotal)}</span></div>
        </div>
        <div class="form-row">
          <label>Prévia da mensagem para WhatsApp:</label>
          <textarea rows="8" readonly id="waPreviewArea">${esc(waText)}</textarea>
        </div>
      `,
      footerHtml: `
        <button class="btn btn-sm" id="pdClose" type="button">Fechar</button>
        <button class="btn btn-green btn-sm" id="pdCopy" type="button">Copiar Mensagem</button>
      `,
      onMount(card) {
        $("#pdClose", card).onclick = closeModal;
        $("#pdCopy", card).onclick = () => copyWhatsApp(s, personId);
      }
    });
  }

  function openNewMonthModal() {
    const ids = getSortedMonthIds();
    const lastId = ids[ids.length - 1] || "2027-01";
    const suggested = FinanceEngine.addMonths(lastId, 1);

    openModal({
      title: "Criar Novo Mês",
      bodyHtml: `
        <div class="form-grid-2">
          <div class="form-row">
            <label>Mês (AAAA-MM)</label>
            <input type="text" id="nmId" value="${esc(suggested)}" placeholder="2027-02" />
          </div>
          <div class="form-row">
            <label>Copiar base de:</label>
            <select id="nmSrc">
              ${ids.slice().reverse().map(id => `<option value="${esc(id)}">${esc(db.months[id].label)}</option>`).join("")}
            </select>
          </div>
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:0.86rem;">
          <input type="checkbox" id="nmRev" checked /> Copiar receitas (Salário, VT)
        </label>
        <label style="display:flex;align-items:center;gap:8px;font-size:0.86rem;">
          <input type="checkbox" id="nmExp" checked /> Copiar despesas fixas/pessoais (como pendentes)
        </label>
        <label style="display:flex;align-items:center;gap:8px;font-size:0.86rem;">
          <input type="checkbox" id="nmCards" checked /> Copiar estrutura de cartões virtuais Nubank (zerados)
        </label>
        <label style="display:flex;align-items:center;gap:8px;font-size:0.86rem;">
          <input type="checkbox" id="nmProj" /> Pré-lançar parcelas futuras automaticamente (desmarque se for importar o CSV completo do Nubank)
        </label>
      `,
      footerHtml: `
        <button class="btn btn-sm" id="nmCancel" type="button">Cancelar</button>
        <button class="btn btn-primary btn-sm" id="nmCreate" type="button">Criar Mês</button>
      `,
      onMount(card) {
        $("#nmCancel", card).onclick = closeModal;
        $("#nmCreate", card).onclick = () => {
          const newId = $("#nmId", card).value.trim();
          if (!/^\d{4}-\d{2}$/.test(newId)) return toast("Use o formato AAAA-MM (ex: 2027-02).");
          if (db.months[newId]) return toast("Este mês já existe!");
          const srcId = $("#nmSrc", card).value;
          db.months[newId] = FinanceEngine.createNextMonth(db, newId, srcId, {
            copyRevenues: $("#nmRev", card).checked,
            copyExpenses: $("#nmExp", card).checked,
            copyCards: $("#nmCards", card).checked,
            projectInstallments: $("#nmProj", card).checked
          });
          db.activeMonthId = newId;
          scheduleSave(); closeModal(); renderAll();
          toast(`${db.months[newId].label} criado com sucesso!`);
        };
      }
    });
  }

  function openNewRuleModal() {
    openModal({
      title: "Nova Regra Automática de Rateio",
      bodyHtml: `
        <div class="form-row"><label>Palavra-chave na descrição (ex: Netflix, Ferreira Cost)</label><input type="text" id="rlMatch" /></div>
        <div class="form-row">
          <label>Quem divide igualmente?</label>
          <div class="toolbar-group">
            ${db.people.filter(p => p.active).map(p => `<label class="person-chip" style="cursor:pointer;"><input type="checkbox" data-rl-p="${esc(p.id)}" /> ${esc(p.name)}</label>`).join("")}
          </div>
        </div>
      `,
      footerHtml: `
        <button class="btn btn-sm" id="rlCancel" type="button">Cancelar</button>
        <button class="btn btn-primary btn-sm" id="rlSave" type="button">Salvar Regra</button>
      `,
      onMount(card) {
        $("#rlCancel", card).onclick = closeModal;
        $("#rlSave", card).onclick = () => {
          const match = $("#rlMatch", card).value.trim();
          const pids = $$("[data-rl-p]:checked", card).map(c => c.dataset.rlP);
          if (!match || pids.length === 0) return toast("Informe a palavra-chave e ao menos 1 pessoa.");
          db.splitRules.push({
            id: uid("rule"),
            match,
            mode: "equal",
            personIds: pids,
            label: `${match} (${pids.map(id => getPerson(id).name).join(" + ")})`
          });
          scheduleSave(); closeModal(); renderAll();
          toast("Regra criada!");
        };
      }
    });
  }

  function openNewPersonModal() {
    openModal({
      title: "Cadastrar Nova Pessoa",
      bodyHtml: `
        <div class="form-grid-2">
          <div class="form-row"><label>Nome</label><input type="text" id="npName" placeholder="Ex: João" /></div>
          <div class="form-row"><label>Cor da etiqueta</label><input type="color" id="npColor" value="#2563eb" style="height:38px;padding:2px;" /></div>
        </div>
      `,
      footerHtml: `
        <button class="btn btn-sm" id="npCancel" type="button">Cancelar</button>
        <button class="btn btn-primary btn-sm" id="npSave" type="button">Cadastrar</button>
      `,
      onMount(card) {
        $("#npCancel", card).onclick = closeModal;
        $("#npSave", card).onclick = () => {
          const name = $("#npName", card).value.trim();
          if (!name) return toast("Digite o nome.");
          const id = name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_");
          if (db.people.some(p => p.id === id)) return toast("Já existe uma pessoa com esse nome.");
          db.people.push({ id, name, isOwner: false, color: $("#npColor", card).value, active: true });
          scheduleSave(); closeModal(); renderAll();
          toast(`${name} cadastrado(a)!`);
        };
      }
    });
  }

  function openDriveSyncModal() {
    const cfg = DriveSync.loadConfig();
    const connected = DriveSync.isConnected();
    const curOrigin = window.location.origin;
    const hasLocalMonths = Object.keys(db.months || {}).length > 0;

    openModal({
      title: "Sincronização Privada — Google Drive",
      bodyHtml: `
        <div class="alert ${connected ? "alert-ok" : "alert-info"}" style="margin-bottom:0;">
          <div>
            <b>Status:</b> ${connected ? "Conectado ao seu Google Drive" : "Desconectado"}<br/>
            <b>Arquivo privado:</b> <code>${esc(DriveSync.FILE_NAME)}</code>
            ${driveLastSync ? `<br/><b>Última sincronização:</b> ${driveLastSync.toLocaleTimeString("pt-BR")}` : ""}
          </div>
        </div>

        <div class="form-row">
          <label>Google OAuth Client ID (Web Application)</label>
          <input type="text" id="drvClientId" value="${esc(cfg.clientId || "")}" placeholder="Ex: 1234567890-xxxxx.apps.googleusercontent.com" />
          <span class="card-sub">Salvo apenas neste dispositivo. Escopo mínimo <code>drive.file</code> (acessa só o arquivo deste app).</span>
        </div>

        ${connected ? `
          <div class="toolbar-group">
            <button class="btn btn-primary btn-sm" id="drvPullBtn" type="button">Baixar do Drive (Atualizar aqui)</button>
            <button class="btn btn-sm" id="drvPushBtn" type="button" ${!hasLocalMonths ? "disabled" : ""}>Enviar dados daqui para o Drive</button>
            <button class="btn btn-danger btn-sm" id="drvLogoutBtn" type="button">Desconectar</button>
          </div>
        ` : `
          <div class="toolbar-group">
            <button class="btn btn-primary" id="drvConnectBtn" type="button">Entrar com Google e Sincronizar</button>
          </div>
        `}

        <details ${!cfg.clientId ? "open" : ""}>
          <summary style="cursor:pointer;font-size:0.84rem;font-weight:700;color:var(--text-muted);">Como gerar seu Client ID (gratuito, leva 2 min — só faz 1 vez)</summary>
          <ol class="steps-list" style="margin-top:8px;">
            <li>Acesse <b>console.cloud.google.com</b>, crie um projeto (ex.: <i>Controle Faturas</i>) e ative a <b>Google Drive API</b>.</li>
            <li>Em <b>Tela de permissão OAuth</b>, escolha <b>Externo</b>, adicione seu e-mail em <b>Usuários de teste</b>.</li>
            <li>Em <b>Credenciais → Criar credenciais → ID do cliente OAuth → Aplicativo da Web</b>.</li>
            <li>Em <b>Origens JavaScript autorizadas</b>, adicione:<br/><code>${esc(curOrigin)}</code> e <code>http://127.0.0.1:8787</code> (e o link da nuvem quando publicar).</li>
            <li>Copie o <b>ID do cliente</b> gerado e cole no campo acima (ou em <code>config.js</code>).</li>
          </ol>
        </details>
      `,
      footerHtml: `<button class="btn btn-sm" id="drvClose" type="button">Fechar</button>`,
      onMount(card) {
        $("#drvClose", card).onclick = closeModal;

        const clientIdInput = $("#drvClientId", card);
        clientIdInput.onchange = () => {
          DriveSync.saveConfig({ clientId: clientIdInput.value.trim() });
        };

        const connectBtn = $("#drvConnectBtn", card);
        if (connectBtn) {
          connectBtn.onclick = async () => {
            const cid = clientIdInput.value.trim();
            if (!cid) return toast("Cole seu Google OAuth Client ID primeiro.");
            DriveSync.saveConfig({ clientId: cid });
            try {
              updateDriveUI("syncing");
              connectBtn.disabled = true;
              connectBtn.textContent = "Conectando...";
              await DriveSync.signIn({ interactive: true });
              const remote = await DriveSync.downloadData();
              const localCount = Object.keys(db.months || {}).length;

              if (remote.exists && remote.data && Object.keys(remote.data.months || {}).length > 0) {
                const remoteTs = Date.parse(remote.data.updatedAt || 0) || 0;
                const localTs = Date.parse(db.updatedAt || 0) || 0;
                if (localCount === 0 || remoteTs >= localTs) {
                  db = remote.data;
                  localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
                  if (serverMode) {
                    await fetch("/api/data", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify(db, null, 2)
                    }).catch(() => {});
                  }
                  toast("Dados carregados do seu Google Drive!");
                } else {
                  await DriveSync.uploadData(db);
                  toast("Versão local mais recente enviada para o Google Drive!");
                }
              } else if (localCount > 0) {
                db.updatedAt = new Date().toISOString();
                await DriveSync.uploadData(db);
                toast("Arquivo inicial criado no seu Google Drive!");
              } else {
                toast("Conectado! Nenhum arquivo encontrado ainda no Drive.");
              }

              driveLastSync = new Date();
              updateDriveUI();
              setSaveBadge(serverMode ? "Salvo (PC + Drive)" : "Conectado ao Drive", "");
              closeModal();
              renderAll();
            } catch (err) {
              updateDriveUI();
              connectBtn.disabled = false;
              connectBtn.textContent = "Entrar com Google e Sincronizar";
              toast(err.message || "Falha ao conectar ao Google Drive.");
            }
          };
        }

        const pullBtn = $("#drvPullBtn", card);
        if (pullBtn) {
          pullBtn.onclick = async () => {
            try {
              updateDriveUI("syncing");
              const remote = await DriveSync.downloadData();
              if (!remote.exists || !remote.data) {
                updateDriveUI();
                return toast("Nenhum arquivo encontrado no Google Drive.");
              }
              db = remote.data;
              localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
              if (serverMode) {
                await fetch("/api/data", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(db, null, 2)
                }).catch(() => {});
              }
              driveLastSync = new Date();
              updateDriveUI();
              closeModal();
              renderAll();
              toast("Dados atualizados a partir do Google Drive!");
            } catch (err) {
              updateDriveUI();
              toast(err.message || "Erro ao baixar do Drive.");
            }
          };
        }

        const pushBtn = $("#drvPushBtn", card);
        if (pushBtn) {
          pushBtn.onclick = async () => {
            try {
              updateDriveUI("syncing");
              db.updatedAt = new Date().toISOString();
              await DriveSync.uploadData(db);
              driveLastSync = new Date();
              updateDriveUI();
              closeModal();
              toast("Dados enviados para o Google Drive!");
            } catch (err) {
              updateDriveUI();
              toast(err.message || "Erro ao enviar para o Drive.");
            }
          };
        }

        const logoutBtn = $("#drvLogoutBtn", card);
        if (logoutBtn) {
          logoutBtn.onclick = () => {
            DriveSync.signOut();
            driveLastSync = null;
            updateDriveUI();
            closeModal();
            toast("Desconectado do Google Drive.");
          };
        }
      }
    });
  }

  function openBackupModal() {
    openModal({
      title: "Backup & Restauração de Dados",
      bodyHtml: `
        <p class="card-sub" style="margin:0;">Seus dados ficam salvos em <code>dados/financas.json</code> quando aberto via <code>iniciar.bat</code>. Você também pode baixar ou restaurar um arquivo JSON a qualquer momento.</p>
        <div class="toolbar-group">
          <button class="btn btn-primary btn-sm" id="bkDownload" type="button">Baixar Backup (.json)</button>
          ${serverMode ? `<button class="btn btn-sm" id="bkServer" type="button">Criar Snapshot na Pasta Backups</button>` : ""}
        </div>
        <div class="divider"></div>
        <div class="form-row">
          <label>Restaurar a partir de um arquivo <code>.json</code>:</label>
          <input type="file" id="bkRestoreFile" accept=".json" />
        </div>
      `,
      footerHtml: `<button class="btn btn-sm" id="bkClose" type="button">Fechar</button>`,
      onMount(card) {
        $("#bkClose", card).onclick = closeModal;
        $("#bkDownload", card).onclick = () => {
          const blob = new Blob([JSON.stringify(db, null, 2)], { type: "application/json" });
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = `controle_faturas_backup_${new Date().toISOString().slice(0, 10)}.json`;
          a.click();
          toast("Backup baixado!");
        };
        const srvBtn = $("#bkServer", card);
        if (srvBtn) {
          srvBtn.onclick = async () => {
            const res = await fetch("/api/backup", { method: "POST" });
            if (res.ok) toast("Snapshot salvo em dados/backups/!");
            else toast("Erro ao criar snapshot.");
          };
        }
        $("#bkRestoreFile", card).onchange = e => {
          const f = e.target.files[0];
          if (!f) return;
          const reader = new FileReader();
          reader.onload = () => {
            try {
              const parsed = JSON.parse(reader.result);
              if (!parsed.months || !parsed.people) throw new Error("Formato inválido");
              db = parsed;
              scheduleSave(); closeModal(); renderAll();
              toast("Backup restaurado com sucesso!");
            } catch {
              toast("Arquivo JSON inválido.");
            }
          };
          reader.readAsText(f, "utf-8");
        };
      }
    });
  }

  function copyWhatsApp(summary, personId) {
    const text = FinanceEngine.buildWhatsAppMessage(summary, personId);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => {
        toast(`Resumo de ${getPerson(personId).name} copiado para o WhatsApp!`);
      }).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    toast("Mensagem copiada!");
  }

  /* ================= BOOTSTRAP ================= */
  async function init() {
    initTheme();
    await loadDatabase();

    // Wire topbar & nav
    $("#monthSelect").onchange = e => switchMonth(e.target.value);
    $("#btnPrevMonth").onclick = () => {
      const ids = getSortedMonthIds();
      const idx = ids.indexOf(getActiveMonthId());
      if (idx > 0) switchMonth(ids[idx - 1]);
    };
    $("#btnNextMonth").onclick = () => {
      const ids = getSortedMonthIds();
      const idx = ids.indexOf(getActiveMonthId());
      if (idx >= 0 && idx < ids.length - 1) switchMonth(ids[idx + 1]);
    };
    $("#btnNewMonth").onclick = openNewMonthModal;
    $("#btnDriveSync").onclick = openDriveSyncModal;
    $("#btnBackup").onclick = openBackupModal;
    $("#btnTheme").onclick = toggleTheme;
    updateDriveUI();
    $("#modalClose").onclick = closeModal;
    $("#modalBackdrop").onclick = e => { if (e.target.id === "modalBackdrop") closeModal(); };
    document.addEventListener("keydown", e => { if (e.key === "Escape") closeModal(); });

    $$("#mainNav .tab-btn").forEach(btn => {
      btn.onclick = () => {
        activeTab = btn.dataset.tab;
        renderAll();
      };
    });

    renderAll();
  }

  init();
})();
