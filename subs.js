// ==================== SUBSCRIPTIONS & RENEWALS (MIS & Budget) — 18 Dec 2026 ====================
// AI tool subscriptions (Claude AI, ChatGPT, Google AI Pro …), their monthly invoices, renewals and
// discontinued accounts. Tables: ai_subscriptions, ai_subscription_invoices (migration 029).
// Passwords live in ai_subscription_secrets, encrypted with a key in Supabase Vault; nobody reads that
// table directly. "Subscription credentials → View" lets a person reveal / copy a password (each
// reveal is written to the Activity Log); "→ Edit" lets them set or change one.
// Only the card network and last 4 digits are kept (e.g. Visa-2001); the database refuses full numbers.

registerModule({ key: 'subscriptions', name: 'Subscriptions & Renewals', category: 'MIS & Budget',
  description: 'AI tool subscriptions, monthly invoices, renewals and discontinued accounts', actions: ['view', 'create', 'edit', 'delete', 'export'], sort: 200, tabs: ['subs'] });
registerModule({ key: 'subscription_credentials', name: 'Subscription credentials', category: 'MIS & Budget',
  description: 'See / copy (View) and set (Edit) the saved passwords of subscription accounts; every view is logged', actions: ['view', 'edit'], sort: 201 });

const SUB_PLATFORMS = ['Claude AI', 'ChatGPT', 'Google AI Pro', 'Other'];
const SUB_PLANS = ['Pro Model', 'Premium Model', 'Group / Team Ticket', '$25 / mo Plan', '$100 / mo Plan', '$147.50 / mo Plan'];
const SUB_CARD_TYPES = ['Credit Card', 'Debit Card', 'Not Specified'];
const subState = { tab: 'overview', q: '', status: '', platform: '', plan: '', month: '', iq: '', loaded: false, busy: false,
  subs: [], invoices: [], hasPw: new Set(), shown: new Map(), rate: 85, modal: null };
try { const r = parseFloat(localStorage.getItem('sm_usd_inr_rate')); if (r > 0) subState.rate = r; } catch (e) { /* storage off */ }

// The page lives in the home area like the other pages (it was a "coming soon" placeholder before).
(function subSetUp() {
  if (!HOME_TABS.includes('subs')) HOME_TABS.push('subs');
  const strip = document.getElementById('tab-btn-access')?.parentElement;
  const holder = document.getElementById('home-tab-access')?.parentElement;
  if (strip && !document.getElementById('tab-btn-subs')) {
    const b = document.createElement('button'); b.id = 'tab-btn-subs'; b.textContent = 'Subscriptions & Renewals';
    b.className = 'hidden px-4 py-2.5 text-sm font-semibold border-b-2 border-transparent text-slate-500 hover:text-slate-800';
    b.onclick = () => switchHomeTab('subs'); strip.appendChild(b);
  }
  if (holder && !document.getElementById('home-tab-subs')) { const d = document.createElement('div'); d.id = 'home-tab-subs'; d.className = 'hidden'; holder.appendChild(d); }
  if (typeof SB_TITLES !== 'undefined') SB_TITLES.subs = ['MIS & Budget', 'Subscriptions & Renewals'];
  if (typeof TAB_TITLES !== 'undefined') TAB_TITLES.subs = 'Subscriptions & Renewals';
})();

// ---------- helpers ----------
const SUB_MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const subMonth = d => { if (!d) return ''; const [y, m] = String(d).slice(0, 7).split('-'); return `${SUB_MON[+m - 1]}-${y}`; };
const subINR = n => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const subUSD = n => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const subById = id => subState.subs.find(s => s.id === id);
const subInvOf = id => subState.invoices.filter(i => i.subscription_id === id);
// Plan price, and the spend it implies: amount x billing periods from the start date up to today
// (or up to the month it was cut). Shown next to the invoices actually logged.
const subPrice = s => s.amount == null || s.amount === '' ? '' : (s.currency === 'USD' ? subUSD(s.amount) : subINR(s.amount)) + (s.billing_cycle === 'Yearly' ? ' / year' : ' / month');
function subEstimate(s) {
  if (s.amount == null || s.amount === '' || !s.start_date) return null;
  let end = localDateStr();
  if (s.status === 'Discontinued') {
    if (!s.discontinued_month) return null;
    end = addDays(String(s.discontinued_month).slice(0, 10), -1);   // billed up to the day before the cut month
  }
  const [y, m, d] = String(s.start_date).slice(0, 10).split('-').map(Number), step = s.billing_cycle === 'Yearly' ? 12 : 1;
  let n = 0;
  for (let k = 0; k < 1200; k += step) {
    const dt = new Date(Date.UTC(y, m - 1 + k, 1)); const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
    const iso = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
    if (iso > end) break; n++;
  }
  const amt = n * Number(s.amount);
  return { n, usd: s.currency === 'USD' ? amt : 0, inr: s.currency === 'USD' ? 0 : amt };
}
const subEstAll = list => list.reduce((t, s) => { const e = subEstimate(s); if (!e) { t.missing++; return t; } return { usd: t.usd + e.usd, inr: t.inr + e.inr, missing: t.missing }; }, { usd: 0, inr: 0, missing: 0 });
const subMoney = t => [t.usd ? subUSD(t.usd) : '', t.inr ? subINR(t.inr) : ''].filter(Boolean).join(' + ') || '₹0.00';
const subSpend = list => list.reduce((t, i) => ({ usd: t.usd + Number(i.amount_usd || 0), inr: t.inr + Number(i.amount_inr || 0) }), { usd: 0, inr: 0 });
const subCan = a => can('subscriptions', a);
function subToast(msg) { if (typeof chToast === 'function') chToast(msg); }
function subPlatformChip(p) {
  const cls = p === 'Claude AI' ? 'sub-pf-claude' : p === 'ChatGPT' ? 'sub-pf-gpt' : p === 'Google AI Pro' ? 'sub-pf-google' : 'sub-pf-other';
  return `<span class="sub-chip ${cls}">${esc(p)}</span>`;
}
function subPlanChip(p) {
  const l = String(p || 'Pro Model').toLowerCase();
  const cls = l.includes('premium') ? 'sub-plan-premium' : l.includes('pro') ? 'sub-plan-pro' : (l.includes('group') || l.includes('team')) ? 'sub-plan-team' : (l.includes('$') || l.includes('₹')) ? 'sub-plan-price' : 'sub-plan-other';
  return `<span class="sub-chip ${cls}">${esc(p || 'Pro Model')}</span>`;
}
function subStatusChip(s) {
  return s.status === 'Active' ? '<span class="sub-chip sub-st-active"><span class="sub-dot"></span>Active</span>'
    : '<span class="sub-chip sub-st-cut"><span class="sub-dot"></span>Discontinued</span>';
}
async function subCopy(text, label) {
  if (!text) return subToast('Nothing to copy');
  try { await navigator.clipboard.writeText(text); subToast(`${label} copied`); }
  catch (e) {
    const t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); subToast(`${label} copied`); } catch (e2) { subToast('Copy failed'); }
    t.remove();
  }
}

// ---------- data ----------
async function subLoad() {
  const [s, i] = await Promise.all([
    db.from('ai_subscriptions').select('*').order('status').order('name'),
    db.from('ai_subscription_invoices').select('*').order('billing_month', { ascending: false }).order('invoice_date', { ascending: false })
  ]);
  if (s.error) throw s.error;
  subState.subs = s.data || [];
  subState.invoices = i.data || [];
  const ids = subState.subs.map(x => x.id);
  const { data: pw } = ids.length ? await db.rpc('sub_has_password', { p_ids: ids }) : { data: [] };
  subState.hasPw = new Set((pw || []).map(r => r.subscription_id));
  subState.loaded = true;
}

async function renderSubsPage(reload) {
  const box = document.getElementById('home-tab-subs');
  if (!box) return;
  if (!subState.loaded || reload) {
    if (!subState.loaded) box.innerHTML = '<div class="bg-white rounded-xl border border-slate-200 p-8 text-sm text-slate-500">Loading subscriptions…</div>';
    try { await subLoad(); }
    catch (e) { box.innerHTML = `<div class="bg-white rounded-xl border border-red-200 p-6 text-sm text-red-700">Could not load subscriptions: ${esc(e.message || e)}</div>`; return; }
  }
  const tabs = [['overview', 'Overview & Accounts'], ['vault', 'Credentials & Vault'], ['ledger', 'Monthly Invoice Ledger'], ['cut', 'Discontinued History']];
  box.innerHTML = `
  <div class="space-y-4 sub-page">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div><h2 class="text-xl font-bold text-slate-900">Subscriptions &amp; Renewals</h2>
        <p class="text-sm text-slate-500">AI tool accounts, who uses them, the card they're billed to, monthly invoices and renewals.</p></div>
      <div class="flex flex-wrap items-center gap-2">
        <label class="sub-rate" title="Exchange rate used for the combined INR estimate (saved on this device)">USD → INR ₹
          <input type="number" min="1" step="0.5" value="${esc(subState.rate)}" oninput="subSetRate(this.value)" class="w-16 bg-transparent font-semibold text-right focus:outline-none" aria-label="USD to INR rate"></label>
        ${subCan('create') ? '<button type="button" onclick="subOpenEdit()" class="px-3 py-2 rounded-lg bg-blue-900 hover:bg-blue-800 text-white text-sm font-bold">+ New Subscription</button>' : ''}
      </div>
    </div>
    <div id="sub-kpis" class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">${subKpis()}</div>
    <div class="flex flex-wrap gap-2" role="tablist" aria-label="Subscriptions">
      ${tabs.map(([k, l]) => `<button type="button" role="tab" aria-selected="${subState.tab === k}" onclick="subState.tab='${k}'; renderSubsPage()" class="ch-tab ${subState.tab === k ? 'is-on' : ''}">${l}${k === 'cut' ? ` <span class="ch-count">${subState.subs.filter(s => s.status === 'Discontinued').length}</span>` : ''}</button>`).join('')}
    </div>
    <div id="sub-body">${{ overview: subOverview, vault: subVault, ledger: subLedger, cut: subCutHistory }[subState.tab]()}</div>
  </div>`;
}

function subSetRate(v) {
  const r = parseFloat(v);
  if (!(r > 0)) return;
  subState.rate = r;
  try { localStorage.setItem('sm_usd_inr_rate', String(r)); } catch (e) { /* storage off */ }
  const k = document.getElementById('sub-kpis'); if (k) k.innerHTML = subKpis();
}

// ---------- KPI cards ----------
function subSpendCard(combined, t) {
  const e = subEstAll(subState.subs), est = e.inr + e.usd * subState.rate, gap = est - combined;
  return `<div class="md-kpi sub-kpi sub-k-blue" title="Logged = invoices in the ledger (failed left out). Estimated = each subscription's amount × billing periods from its start date to today (or to the cut month). USD at ₹${esc(subState.rate)}.">
    <span class="min-w-0 flex-1"><span class="md-k">Cumulative spend</span>
      <span class="grid grid-cols-2 gap-2 mt-1">
        <span class="min-w-0"><span class="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Logged invoices</span><span class="sub-kv block text-xl font-bold truncate">${subINR(combined)}</span></span>
        <span class="min-w-0"><span class="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">Estimated from plans</span><span class="block text-xl font-bold truncate text-slate-700">${subINR(est)}</span></span>
      </span>
      <span class="block text-xs text-slate-500 mt-1">${gap > 0.5 ? `<b class="sub-overdue">${subINR(gap)} not invoiced</b>` : gap < -0.5 ? `Invoices exceed the estimate by ${subINR(-gap)}` : 'Invoices match the estimate'}${e.missing ? ` · <span class="sub-warn">${e.missing} without amount / start date</span>` : ''}</span></span>
    <span class="md-ico sub-ki" aria-hidden="true">₹</span></div>`;
}

function subKpis() {
  const active = subState.subs.filter(s => s.status === 'Active');
  const cut = subState.subs.length - active.length;
  const t = subSpend(subState.invoices.filter(i => i.payment_status !== 'Failed'));
  const combined = t.inr + t.usd * subState.rate;
  const today = localDateStr();
  const withDate = active.filter(s => s.next_renewal).sort((a, b) => a.next_renewal.localeCompare(b.next_renewal));
  const next = withDate.find(s => s.next_renewal >= today) || withDate[0];
  const overdue = next && next.next_renewal < today;
  const card = (label, value, sub, tone, ico) => `<div class="md-kpi sub-kpi sub-k-${tone}">
    <span class="min-w-0"><span class="md-k">${label}</span><span class="sub-kv block text-2xl font-bold mt-1 truncate">${value}</span><span class="block text-xs text-slate-500 mt-1 truncate">${sub}</span></span>
    <span class="md-ico sub-ki" aria-hidden="true">${ico}</span></div>`;
  return card('Active / Live', active.length, 'Running subscriptions', 'green', '✓')
    + card('Discontinued / Cut', cut, 'Historical accounts', 'slate', '⦸')
    + subSpendCard(combined, t)
    + card('Next renewal', next ? esc(fmtDMY(next.next_renewal)) : 'None scheduled',
      next ? `${overdue ? '<b class="sub-overdue">Overdue · </b>' : ''}${esc(next.name)}${next.card_last4 ? ` (${esc(next.card_last4)})` : ''}` : 'No active renewal date', overdue ? 'red' : 'amber', '📅');
}

// ---------- Tab 1: Overview & Accounts ----------
function subPriceHtml(s) {
  return subPrice(s) ? `<div class="text-xs font-semibold text-slate-800 mt-1">${esc(subPrice(s))}</div>${s.start_date ? `<div class="text-[10px] text-slate-400">since ${esc(fmtDMY(s.start_date))}</div>` : '<div class="text-[10px] sub-warn">No start date</div>'}`
    : '<div class="text-[11px] sub-warn mt-1">No amount set</div>';
}
function subSpendHtml(s) {
  const logged = subSpend(subInvOf(s.id).filter(i => i.payment_status !== 'Failed')), e = subEstimate(s);
  return `<div title="Invoices logged"><span class="text-slate-400">Logged</span> <b class="text-slate-800">${subMoney(logged)}</b></div>
    <div class="mt-0.5" title="${e ? `${e.n} ${s.billing_cycle === 'Yearly' ? 'year' : 'month'}${e.n === 1 ? '' : 's'} × ${esc(subPrice(s))}` : 'Set the amount and start date to estimate'}"><span class="text-slate-400">Est.</span> ${e ? `<b class="text-slate-800">${subMoney(e)}</b> <span class="text-slate-400">(${e.n}×)</span>` : '<span class="sub-warn">—</span>'}</div>`;
}
function subOverview() {
  const q = subState.q.trim().toLowerCase();
  const rows = subState.subs.filter(s => {
    if (subState.status && s.status !== subState.status) return false;
    if (subState.platform && s.platform !== subState.platform) return false;
    if (subState.plan && !String(s.plan_type || '').toLowerCase().includes(subState.plan.toLowerCase())) return false;
    if (q && ![s.name, s.platform, s.plan_type, s.owner, s.email, s.card_last4, s.department, ...(s.shared_with || [])].join(' ').toLowerCase().includes(q)) return false;
    return true;
  });
  const sel = 'rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white';
  const ed = subCan('edit');
  return `<div class="bg-white rounded-xl border border-slate-200 shadow-sm">
    <div class="p-4 flex flex-col md:flex-row gap-2 md:items-center justify-between border-b border-slate-100">
      <input id="sub-q" type="search" value="${esc(subState.q)}" placeholder="Search name, owner, email, card, shared users…" oninput="subState.q=this.value; subRefreshKeep('sub-q')" class="${sel} md:max-w-sm w-full" aria-label="Search subscriptions">
      <div class="flex flex-wrap gap-2">
        <select class="${sel}" onchange="subState.status=this.value; renderSubsPage()" aria-label="Status"><option value="">Status: All</option>${['Active', 'Discontinued'].map(v => `<option ${subState.status === v ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <select class="${sel}" onchange="subState.platform=this.value; renderSubsPage()" aria-label="Platform"><option value="">Platform: All</option>${[...new Set([...SUB_PLATFORMS, ...subState.subs.map(s => s.platform)])].map(v => `<option ${subState.platform === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
        <select class="${sel}" onchange="subState.plan=this.value; renderSubsPage()" aria-label="Plan / Tier"><option value="">Plan / Tier: All</option>${[['Pro', 'Pro Model'], ['Premium', 'Premium Model'], ['Group', 'Group / Team Ticket'], ['147.50', '$147.50 / mo Plan'], ['100', '$100 / mo Plan'], ['25', '$25 / mo Plan']].map(([v, l]) => `<option value="${v}" ${subState.plan === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
      </div>
    </div>
    <div class="overflow-x-auto"><table class="w-full text-sm sub-table">
      <thead><tr><th>Subscription &amp; Platform</th><th>Plan / Price</th><th>Owner &amp; Shared With</th><th>Account Email</th><th>Card Used</th><th>Status</th><th>Last Invoice / Renewal</th><th class="text-right">Spend: logged · est.</th><th class="text-right">Actions</th></tr></thead>
      <tbody>${rows.length ? rows.map(s => `<tr>
        <td><div class="font-semibold text-slate-900">${esc(s.name)}</div><div class="mt-1">${subPlatformChip(s.platform)}</div></td>
        <td>${subPlanChip(s.plan_type)}${subPriceHtml(s)}</td>
        <td><div class="font-medium text-slate-800">${esc(s.owner)}</div><div class="flex flex-wrap gap-1 mt-1">${(s.shared_with || []).length ? s.shared_with.map(u => `<span class="sub-tag">${esc(u)}</span>`).join('') : '<span class="text-[11px] text-slate-400">Private</span>'}</div></td>
        <td><div class="text-xs font-mono text-slate-700">${esc(s.email || '—')}</div><div class="text-[11px] text-slate-400 mt-0.5">${esc(s.department || '')}</div></td>
        <td><div class="text-xs font-semibold text-slate-800">${esc(s.card_last4 || 'Not recorded')}</div><div class="text-[11px] text-slate-400">${esc(s.card_type || '')}</div></td>
        <td>${subStatusChip(s)}${s.status === 'Discontinued' ? `<div class="text-[10px] text-slate-400 mt-1">Cut: ${esc(subMonth(s.discontinued_month) || 'Unknown')}</div>` : ''}</td>
        <td class="text-xs"><div><span class="text-slate-400">Last:</span> ${esc(subMonth(s.last_invoice) || 'None')}</div><div class="mt-0.5"><span class="text-slate-400">Next:</span> ${s.next_renewal ? `<span class="${s.status === 'Active' && s.next_renewal < localDateStr() ? 'text-red-600 font-semibold' : ''}">${esc(fmtDMY(s.next_renewal))}</span>` : 'None'}</div></td>
        <td class="text-right text-xs whitespace-nowrap">${subSpendHtml(s)}</td>
        <td class="text-right whitespace-nowrap">${ed ? `<button type="button" onclick="subOpenEdit('${esc(s.id)}')" class="sub-act">Edit</button>
          <button type="button" onclick="subOpenInvoice('${esc(s.id)}')" class="sub-act sub-act-blue">+ Inv</button>
          ${s.status === 'Active' ? `<button type="button" onclick="subOpenCut('${esc(s.id)}')" class="sub-act sub-act-red">Cut</button>` : `<button type="button" onclick="subRestore('${esc(s.id)}')" class="sub-act sub-act-green">Restore</button>`}` : (subCan('delete') ? '' : '<span class="text-[11px] text-slate-400">View only</span>')}
          ${subCan('delete') ? `<button type="button" onclick="subOpenDelete('${esc(s.id)}')" class="sub-act sub-act-red" title="Delete this subscription" aria-label="Delete ${esc(s.name)}">🗑</button>` : ''}</td>
      </tr>`).join('') : '<tr><td colspan="9" class="p-8 text-center text-slate-500">No subscriptions match these filters.</td></tr>'}</tbody>
    </table></div></div>`;
}

// ---------- Tab 2: Credentials & Vault ----------
function subVault() {
  const seePw = can('subscription_credentials', 'view'), setPw = can('subscription_credentials', 'edit'), ed = subCan('edit');
  return `<div class="space-y-3">
    <div class="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">🔒 <b>Security:</b> passwords are stored encrypted and can only be revealed by people with
      <b>Subscription credentials → View</b> (Super Admin unless granted in Manage Users → Roles &amp; Permissions). Every reveal is recorded in the Activity Log.
      ${seePw ? '' : ' You can see usernames but not passwords.'}</div>
    <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">${subState.subs.map(s => {
      const pw = subState.shown.get(s.id), has = subState.hasPw.has(s.id);
      return `<div class="bg-white rounded-xl border border-slate-200 shadow-sm p-4 flex flex-col gap-3">
        <div><h3 class="text-sm font-bold text-slate-900 truncate" title="${esc(s.name)}">${esc(s.name)}</h3><div class="flex flex-wrap gap-1.5 mt-1">${subPlatformChip(s.platform)} ${subStatusChip(s)}</div></div>
        <div class="sub-field"><div class="sub-field-k">Username / Email</div><div class="flex items-center justify-between gap-2">
          <span class="text-xs font-mono truncate">${esc(s.email || '—')}</span>${s.email ? `<button type="button" onclick="subCopy((subById('${esc(s.id)}') || {}).email, 'Email')" class="sub-link">Copy</button>` : ''}</div></div>
        <div class="sub-field"><div class="sub-field-k">Password</div><div class="flex items-center justify-between gap-2">
          <span class="text-xs font-mono truncate">${!has ? '<i class="text-slate-400">Not set</i>' : pw !== undefined ? esc(pw) : '••••••••••••'}</span>
          <span class="flex gap-2 shrink-0">${has && seePw ? `<button type="button" onclick="subTogglePw('${esc(s.id)}')" class="sub-link sub-link-muted">${pw !== undefined ? 'Hide' : 'Show'}</button>
            <button type="button" onclick="subCopyPw('${esc(s.id)}')" class="sub-link">Copy</button>` : ''}
            ${setPw ? `<button type="button" onclick="subSetPw('${esc(s.id)}')" class="sub-link sub-link-muted">${has ? 'Change' : 'Set'}</button>` : ''}</span></div></div>
        <div class="pt-2 border-t border-slate-100"><div class="sub-field-k mb-1">Shared with</div>
          <div class="flex flex-wrap gap-1.5 min-h-[22px]">${(s.shared_with || []).length ? s.shared_with.map((u, i) => `<span class="sub-tag">${esc(u)}${ed ? `<button type="button" onclick="subUnshare('${esc(s.id)}', ${i})" class="ml-1 font-bold hover:text-red-600" aria-label="Remove ${esc(u)}">×</button>` : ''}</span>`).join('') : '<span class="text-xs text-slate-400">Not shared with anyone</span>'}</div>
          ${ed ? `<form onsubmit="subShare(event, '${esc(s.id)}')" class="flex gap-1.5 mt-2"><input name="u" type="text" placeholder="Add a person or team…" class="flex-1 min-w-0 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs" aria-label="Share with">
            <button type="submit" class="px-2.5 py-1.5 rounded-lg bg-blue-900 text-white text-xs font-semibold">Add</button></form>` : ''}</div>
      </div>`; }).join('') || '<p class="text-sm text-slate-500">No subscriptions yet.</p>'}</div></div>`;
}
async function subFetchPw(id) {
  const { data, error } = await db.rpc('sub_reveal_password', { p_id: id });
  if (error) { alert(error.message); return null; }
  return data || '';
}
async function subTogglePw(id) {
  if (subState.shown.has(id)) subState.shown.delete(id);
  else { const pw = await subFetchPw(id); if (pw === null) return; subState.shown.set(id, pw); setTimeout(() => { subState.shown.delete(id); if (subState.tab === 'vault') renderSubsPage(); }, 60000); }
  renderSubsPage();
}
async function subCopyPw(id) { const pw = subState.shown.has(id) ? subState.shown.get(id) : await subFetchPw(id); if (pw !== null) subCopy(pw, 'Password'); }
async function subSetPw(id) {
  const s = subById(id);
  const pw = window.prompt(`New password for ${s ? s.name : 'this account'} (leave empty to remove the saved password):`, '');
  if (pw === null) return;
  const { error } = await db.rpc('sub_set_password', { p_id: id, p_password: pw });
  if (error) return alert(error.message);
  subState.shown.delete(id);
  subToast(pw ? 'Password saved (encrypted).' : 'Saved password removed.');
  renderSubsPage(true);
}
async function subShare(e, id) {
  e.preventDefault();
  const v = e.target.u.value.trim(); if (!v) return;
  const s = subById(id);
  const { error } = await db.from('ai_subscriptions').update({ shared_with: [...(s.shared_with || []), v] }).eq('id', id).select('id');
  if (error) return alert(error.message);
  subToast(`Shared with ${v}`); renderSubsPage(true);
}
async function subUnshare(id, i) {
  const s = subById(id); const list = [...(s.shared_with || [])]; const who = list.splice(i, 1)[0];
  const { error } = await db.from('ai_subscriptions').update({ shared_with: list }).eq('id', id).select('id');
  if (error) return alert(error.message);
  subToast(`Removed ${who}`); renderSubsPage(true);
}

// ---------- Tab 3: Monthly Invoice Ledger ----------
function subLedgerRows() {
  const q = subState.iq.trim().toLowerCase();
  return subState.invoices.filter(i => {
    if (subState.month && i.billing_month !== subState.month) return false;
    const s = subById(i.subscription_id) || {};
    return !q || [i.invoice_number, s.name, s.platform, i.card_used, subMonth(i.billing_month), i.payment_status].join(' ').toLowerCase().includes(q);
  });
}
function subLedger() {
  const months = [...new Set(subState.invoices.map(i => i.billing_month))].sort().reverse();
  const rows = subLedgerRows();
  const tot = subSpend(rows.filter(i => i.payment_status !== 'Failed'));
  const sel = 'rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white';
  const del = subCan('delete');
  return `<div class="bg-white rounded-xl border border-slate-200 shadow-sm">
    <div class="p-4 flex flex-col md:flex-row gap-2 md:items-center justify-between border-b border-slate-100">
      <div class="flex flex-wrap gap-2">
        <select class="${sel}" onchange="subState.month=this.value; renderSubsPage()" aria-label="Billing month"><option value="">Month: All</option>${months.map(m => `<option value="${m}" ${subState.month === m ? 'selected' : ''}>${esc(subMonth(m))}</option>`).join('')}</select>
        <input id="sub-iq" type="search" value="${esc(subState.iq)}" placeholder="Search invoice #, account, card…" oninput="subState.iq=this.value; subRefreshKeep('sub-iq')" class="${sel}" aria-label="Search invoices">
      </div>
      <div class="flex flex-wrap gap-2">
        ${subCan('export') ? '<button type="button" onclick="subExportCsv()" class="px-3 py-2 rounded-lg border border-blue-200 bg-blue-50 text-blue-800 text-sm font-semibold hover:bg-blue-100">⬇ Export CSV</button>' : ''}
        ${subCan('edit') ? '<button type="button" onclick="subOpenInvoice()" class="px-3 py-2 rounded-lg bg-blue-900 hover:bg-blue-800 text-white text-sm font-bold">+ Add Invoice</button>' : ''}
      </div>
    </div>
    <div class="overflow-x-auto"><table class="w-full text-sm sub-table">
      <thead><tr><th>Billing Month</th><th>Invoice #</th><th>Subscription</th><th>Date</th><th class="text-right">USD Amount</th><th class="text-right">INR Amount</th><th>Card Used</th><th>Status</th>${del ? '<th></th>' : ''}</tr></thead>
      <tbody>${rows.length ? rows.map(i => { const s = subById(i.subscription_id) || {}; return `<tr>
        <td class="font-medium text-slate-800">${esc(subMonth(i.billing_month))}</td>
        <td class="font-mono text-xs">${esc(i.invoice_number)}</td>
        <td><div class="font-medium text-slate-900">${esc(s.name || '—')}</div><div class="text-[11px] text-slate-400">${esc(s.platform || '')}</div></td>
        <td class="text-xs">${esc(fmtDMY(i.invoice_date))}</td>
        <td class="text-right font-semibold ${Number(i.amount_usd) ? 'text-slate-900' : 'text-slate-300'}">${Number(i.amount_usd) ? subUSD(i.amount_usd) : '—'}</td>
        <td class="text-right font-semibold ${Number(i.amount_inr) ? 'text-slate-900' : 'text-slate-300'}">${Number(i.amount_inr) ? subINR(i.amount_inr) : '—'}</td>
        <td class="text-xs font-medium">${esc(i.card_used || '—')}</td>
        <td><span class="sub-chip ${i.payment_status === 'Paid' ? 'sub-st-active' : i.payment_status === 'Failed' ? 'sub-st-failed' : 'sub-st-pending'}">${esc(i.payment_status)}</span></td>
        ${del ? `<td class="text-right"><button type="button" onclick="subDeleteInvoice('${esc(i.id)}')" class="sub-act sub-act-red" title="Delete this invoice" aria-label="Delete invoice ${esc(i.invoice_number)}">✕</button></td>` : ''}
      </tr>`; }).join('') : `<tr><td colspan="${del ? 9 : 8}" class="p-8 text-center text-slate-500">No invoices found.</td></tr>`}</tbody>
      ${rows.length ? `<tfoot><tr><td colspan="4" class="font-semibold text-slate-700">Total (${rows.length} invoice${rows.length === 1 ? '' : 's'}, failed left out)</td>
        <td class="text-right font-bold">${subUSD(tot.usd)}</td><td class="text-right font-bold">${subINR(tot.inr)}</td><td colspan="${del ? 3 : 2}" class="text-xs text-slate-500">≈ ${subINR(tot.inr + tot.usd * subState.rate)} combined</td></tr></tfoot>` : ''}
    </table></div></div>`;
}
function subExportCsv() {
  if (!subCan('export')) return;
  const rows = [['Billing Month', 'Invoice #', 'Subscription', 'Platform', 'Plan / Tier', 'Invoice Date', 'USD Amount', 'INR Amount', 'Card Used', 'Status']];
  subLedgerRows().forEach(i => { const s = subById(i.subscription_id) || {};
    rows.push([subMonth(i.billing_month), i.invoice_number, s.name || '', s.platform || '', s.plan_type || '', fmtDMY(i.invoice_date), Number(i.amount_usd || 0).toFixed(2), Number(i.amount_inr || 0).toFixed(2), i.card_used || '', i.payment_status]); });
  downloadCsv(`StudyMEDIC_AI_Invoices_${localDateStr()}.csv`, rows);
}
async function subDeleteInvoice(id) {
  const i = subState.invoices.find(x => x.id === id);
  if (!i || !confirm(`Delete invoice ${i.invoice_number} (${subMonth(i.billing_month)})? This can't be undone.`)) return;
  const { error } = await db.from('ai_subscription_invoices').delete().eq('id', id);
  if (error) return alert(error.message);
  subToast('Invoice deleted.'); renderSubsPage(true);
}

// ---------- Tab 4: Discontinued History ----------
function subCutHistory() {
  const rows = subState.subs.filter(s => s.status === 'Discontinued')
    .sort((a, b) => String(b.discontinued_month || '').localeCompare(String(a.discontinued_month || '')));
  return `<div class="bg-white rounded-xl border border-slate-200 shadow-sm">
    <div class="p-4 border-b border-slate-100"><h3 class="text-base font-bold text-slate-900">Discontinued / cut subscriptions</h3>
      <p class="text-xs text-slate-500">When each account was cut and how much was spent on it (from its logged invoices).</p></div>
    <div class="overflow-x-auto"><table class="w-full text-sm sub-table">
      <thead><tr><th>Subscription &amp; Platform</th><th>Plan / Price</th><th>Owner &amp; Email</th><th>Discontinued Month</th><th>Last Card Used</th><th class="text-right">Spend: logged · est.</th><th class="text-right">Action</th></tr></thead>
      <tbody>${rows.length ? rows.map(s => { const t = subSpend(subInvOf(s.id).filter(i => i.payment_status !== 'Failed'));
        const parts = [t.usd ? subUSD(t.usd) : '', t.inr ? subINR(t.inr) : ''].filter(Boolean);
        return `<tr>
        <td><div class="font-semibold text-slate-900">${esc(s.name)}</div><div class="mt-1">${subPlatformChip(s.platform)}</div></td>
        <td>${subPlanChip(s.plan_type)}${subPriceHtml(s)}</td>
        <td><div class="font-medium text-slate-800">${esc(s.owner)}</div><div class="text-xs font-mono text-slate-500">${esc(s.email || '')}</div></td>
        <td><span class="sub-chip sub-st-failed">${esc(subMonth(s.discontinued_month) || 'Unknown')}</span></td>
        <td class="text-xs font-medium">${esc(s.card_last4 || 'Not recorded')}</td>
        <td class="text-right text-xs whitespace-nowrap">${subSpendHtml(s)}</td>
        <td class="text-right whitespace-nowrap">${subCan('edit') ? `<button type="button" onclick="subRestore('${esc(s.id)}')" class="sub-act sub-act-green">Reactivate</button>` : ''}
          ${subCan('delete') ? `<button type="button" onclick="subOpenDelete('${esc(s.id)}')" class="sub-act sub-act-red" title="Delete this subscription" aria-label="Delete ${esc(s.name)}">🗑</button>` : ''}</td></tr>`; }).join('')
        : '<tr><td colspan="7" class="p-8 text-center text-slate-500">No discontinued subscriptions.</td></tr>'}</tbody>
    </table></div></div>`;
}

// Keep focus in a search box while the list redraws.
function subRefreshKeep(id) {
  clearTimeout(window.__subT);
  window.__subT = setTimeout(() => { renderSubsPage(); const i = document.getElementById(id); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 200);
}

// ---------- Modals ----------
function subModal(title, body, onSave, saveLabel, danger) {
  let m = document.getElementById('sub-modal');
  if (!m) { m = document.createElement('div'); m.id = 'sub-modal'; m.className = 'fixed inset-0 z-50 flex items-center justify-center p-4'; m.style.background = 'rgba(15, 23, 42, .45)'; document.body.appendChild(m); }
  m.innerHTML = `<div class="bg-white rounded-2xl shadow-xl w-full flex flex-col overflow-hidden sub-modal" style="max-width: 40rem; max-height: 90vh" role="dialog" aria-modal="true" aria-labelledby="sub-m-title">
    <div class="px-5 py-4 border-b border-slate-100 flex items-center justify-between"><h3 id="sub-m-title" class="font-bold text-slate-900">${title}</h3>
      <button type="button" onclick="subCloseModal()" class="text-slate-400 hover:text-slate-700 text-xl leading-none" aria-label="Close">×</button></div>
    <form id="sub-m-form" class="p-5 overflow-y-auto space-y-4 text-sm" onsubmit="event.preventDefault(); ${onSave}">${body}
      <p id="sub-m-err" class="hidden text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2"></p>
      <div class="pt-3 border-t border-slate-100 flex justify-end gap-2">
        <button type="button" onclick="subCloseModal()" class="px-4 py-2 border border-slate-300 rounded-lg text-sm font-semibold">Cancel</button>
        <button type="submit" id="sub-m-save" class="px-4 py-2 rounded-lg text-sm font-bold text-white ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-900 hover:bg-blue-800'}">${saveLabel}</button></div>
    </form></div>`;
  m.classList.remove('hidden');
  m.onkeydown = e => { if (e.key === 'Escape') subCloseModal(); };
  setTimeout(() => { const f = m.querySelector('input, select'); if (f) f.focus(); }, 30);
}
function subCloseModal() { const m = document.getElementById('sub-modal'); if (m) m.classList.add('hidden'); }
function subErr(msg) { const e = document.getElementById('sub-m-err'); e.textContent = msg; e.classList.remove('hidden'); const b = document.getElementById('sub-m-save'); if (b) b.disabled = false; }
const subInp = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white';
const subLbl = 'block text-xs font-semibold text-slate-700 mb-1';
const subMonthVal = d => d ? String(d).slice(0, 7) : '';

function subOpenEdit(id) {
  const s = id ? subById(id) : null;
  const plan = s ? s.plan_type : 'Pro Model';
  const preset = SUB_PLANS.includes(plan) ? plan : 'Custom';
  const pwBox = can('subscription_credentials', 'edit')
    ? `<div><label class="${subLbl}" for="sf-pw">Account password ${s && subState.hasPw.has(s.id) ? '<span class="font-normal text-slate-500">(saved — leave empty to keep)</span>' : '<span class="font-normal text-slate-500">(optional)</span>'}</label>
       <input id="sf-pw" type="password" autocomplete="new-password" class="${subInp}" placeholder="Stored encrypted"></div>` : '';
  subModal(s ? 'Edit subscription' : 'New AI subscription', `
    <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div class="sm:col-span-2"><label class="${subLbl}" for="sf-name">Subscription name *</label><input id="sf-name" required value="${esc(s ? s.name : '')}" placeholder="e.g., Claude AI Team Ops" class="${subInp}"></div>
      <div><label class="${subLbl}" for="sf-platform">Platform *</label><select id="sf-platform" class="${subInp}">${[...new Set([...SUB_PLATFORMS, s ? s.platform : ''])].filter(Boolean).map(p => `<option ${s && s.platform === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></div>
      <div><label class="${subLbl}" for="sf-status">Status *</label><select id="sf-status" class="${subInp}" onchange="document.getElementById('sf-cut-wrap').classList.toggle('hidden', this.value !== 'Discontinued')">${['Active', 'Discontinued'].map(v => `<option ${s && s.status === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div><label class="${subLbl}" for="sf-plan">Plan / subscription type</label><select id="sf-plan" class="${subInp}" onchange="document.getElementById('sf-plan-custom').closest('div').classList.toggle('hidden', this.value !== 'Custom')">
        ${SUB_PLANS.map(p => `<option ${preset === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}<option value="Custom" ${preset === 'Custom' ? 'selected' : ''}>Custom (type the exact plan)</option></select></div>
      <div class="${preset === 'Custom' ? '' : 'hidden'}"><label class="${subLbl}" for="sf-plan-custom">Custom plan label</label><input id="sf-plan-custom" value="${esc(preset === 'Custom' ? plan : '')}" placeholder="e.g., ₹1,950 / mo or ₹23,999.01 / yr" class="${subInp}"></div>
      <div><label class="${subLbl}" for="sf-owner">Primary owner *</label><input id="sf-owner" required value="${esc(s ? s.owner : '')}" placeholder="e.g., Aishwarya" class="${subInp}"></div>
      <div><label class="${subLbl}" for="sf-dept">Department</label><input id="sf-dept" value="${esc(s ? s.department : 'Operations')}" class="${subInp}"></div>
      <div><label class="${subLbl}" for="sf-email">Account email / username</label><input id="sf-email" type="text" value="${esc(s ? s.email || '' : '')}" placeholder="name@studymedic.com" class="${subInp}"></div>
      ${pwBox}
      <div class="sm:col-span-2"><label class="${subLbl}" for="sf-shared">Shared with <span class="font-normal text-slate-500">(comma-separated)</span></label><input id="sf-shared" value="${esc(s ? (s.shared_with || []).join(', ') : '')}" placeholder="e.g., Planning Team, Athul, Cimy" class="${subInp}"></div>
      <div class="sm:col-span-2 grid grid-cols-3 gap-3 p-3 rounded-lg border border-blue-100 bg-blue-50/40">
        <div><label class="${subLbl}" for="sf-amount">Subscription amount</label><input id="sf-amount" type="number" step="0.01" min="0" value="${esc(s && s.amount != null ? s.amount : '')}" placeholder="e.g., 1950" class="${subInp}"></div>
        <div><label class="${subLbl}" for="sf-cur">Currency</label><select id="sf-cur" class="${subInp}">${[['INR', '₹ INR'], ['USD', '$ USD']].map(([v, l]) => `<option value="${v}" ${(s ? s.currency : 'INR') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div><label class="${subLbl}" for="sf-cycle">Billing cycle</label><select id="sf-cycle" class="${subInp}">${['Monthly', 'Yearly'].map(v => `<option ${(s ? s.billing_cycle : 'Monthly') === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
        <div class="col-span-3 sm:col-span-1"><label class="${subLbl}" for="sf-start">Start date (first billing)</label><input id="sf-start" type="date" value="${esc(s ? s.start_date || '' : '')}" class="${subInp}"></div>
        <p class="col-span-3 sm:col-span-2 self-end text-[11px] text-slate-500">Used for the estimated spend (amount × billing periods since the start date) and to fill in new invoices.</p>
      </div>
      <div><label class="${subLbl}" for="sf-ctype">Card type</label><select id="sf-ctype" class="${subInp}">${SUB_CARD_TYPES.map(v => `<option ${(s ? s.card_type : 'Credit Card') === v ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div><label class="${subLbl}" for="sf-card">Card network / last 4</label><input id="sf-card" value="${esc(s ? s.card_last4 || '' : '')}" maxlength="30" placeholder="e.g., Visa-2001 (never the full number)" class="${subInp}"></div>
      <div><label class="${subLbl}" for="sf-renew">Next renewal date</label><input id="sf-renew" type="date" value="${esc(s ? s.next_renewal || '' : '')}" class="${subInp}"></div>
      <div id="sf-cut-wrap" class="${s && s.status === 'Discontinued' ? '' : 'hidden'}"><label class="${subLbl}" for="sf-cut">Discontinued month</label><input id="sf-cut" type="month" value="${esc(s ? subMonthVal(s.discontinued_month) : '')}" class="${subInp}"></div>
    </div>`, `subSaveEdit(${s ? `'${esc(s.id)}'` : 'null'})`, s ? 'Save changes' : 'Add subscription');
}
async function subSaveEdit(id) {
  const v = x => (document.getElementById(x) || {}).value || '';
  const preset = v('sf-plan');
  const plan = preset === 'Custom' ? (v('sf-plan-custom').trim() || 'Custom plan') : preset;
  const status = v('sf-status');
  const rec = { name: v('sf-name').trim(), platform: v('sf-platform'), status, plan_type: plan, owner: v('sf-owner').trim(), department: v('sf-dept').trim() || 'Operations',
    email: v('sf-email').trim() || null, shared_with: v('sf-shared').split(',').map(x => x.trim()).filter(Boolean), card_type: v('sf-ctype'),
    card_last4: v('sf-card').trim() || null, next_renewal: v('sf-renew') || null,
    amount: v('sf-amount') === '' ? null : Math.max(0, parseFloat(v('sf-amount')) || 0), currency: v('sf-cur') || 'INR', billing_cycle: v('sf-cycle') || 'Monthly', start_date: v('sf-start') || null,
    discontinued_month: status === 'Discontinued' && v('sf-cut') ? `${v('sf-cut')}-01` : null };
  if (/\d{7,}/.test(rec.card_last4 || '')) return subErr('Only the card network and last 4 digits can be saved (e.g. Visa-2001), never the full card number.');
  document.getElementById('sub-m-save').disabled = true;
  const q = id ? db.from('ai_subscriptions').update(rec).eq('id', id).select('id') : db.from('ai_subscriptions').insert([rec]).select('id');
  const { data, error } = await q;
  if (error) return subErr(error.message);
  const newId = id || (data && data[0] && data[0].id);
  const pw = v('sf-pw');
  if (pw && newId) { const r = await db.rpc('sub_set_password', { p_id: newId, p_password: pw }); if (r.error) return subErr('Saved, but the password could not be saved: ' + r.error.message); }
  subCloseModal(); subToast(id ? 'Subscription updated.' : 'Subscription added.'); renderSubsPage(true);
}

function subOpenInvoice(id) {
  if (!subState.subs.length) return alert('Add a subscription first.');
  const s = id ? subById(id) : subState.subs.find(x => x.status === 'Active') || subState.subs[0];
  const today = localDateStr();
  subModal('Log monthly invoice', `
    <div><label class="${subLbl}" for="if-sub">Subscription account *</label><select id="if-sub" class="${subInp}" onchange="subInvFill(this.value)">
      ${subState.subs.map(x => `<option value="${esc(x.id)}" ${x.id === s.id ? 'selected' : ''}>${esc(x.name)}${x.status === 'Discontinued' ? ' (discontinued)' : ''}</option>`).join('')}</select></div>
    <div class="grid grid-cols-2 gap-3">
      <div><label class="${subLbl}" for="if-month">Billing month *</label><input id="if-month" type="month" required value="${today.slice(0, 7)}" class="${subInp}"></div>
      <div><label class="${subLbl}" for="if-no">Invoice # *</label><input id="if-no" required placeholder="e.g., INV-CL-005" class="${subInp}"></div>
      <div><label class="${subLbl}" for="if-date">Invoice date *</label><input id="if-date" type="date" required value="${today}" class="${subInp}"></div>
      <div><label class="${subLbl}" for="if-status">Status</label><select id="if-status" class="${subInp}">${['Paid', 'Pending', 'Failed'].map(x => `<option>${x}</option>`).join('')}</select></div>
      <div><label class="${subLbl}" for="if-usd">USD amount ($)</label><input id="if-usd" type="number" step="0.01" min="0" value="${s.currency === 'USD' && s.amount != null ? esc(s.amount) : 0}" class="${subInp}"></div>
      <div><label class="${subLbl}" for="if-inr">INR amount (₹)</label><input id="if-inr" type="number" step="0.01" min="0" value="${s.currency !== 'USD' && s.amount != null ? esc(s.amount) : 0}" class="${subInp}"></div>
    </div>
    <div><label class="${subLbl}" for="if-card">Card used</label><input id="if-card" value="${esc(s.card_last4 || '')}" placeholder="e.g., Visa-2001" class="${subInp}"></div>
    <p id="if-hint" class="text-[11px] text-slate-500">${subInvHint(s)}</p>`, 'subSaveInvoice()', 'Save invoice');
}
function subInvHint(s) {
  return (subPrice(s) ? `Amount filled from the plan price (${esc(subPrice(s))}); change it if this invoice differs. ` : 'This subscription has no amount set (Edit to add one). ')
    + "Saving updates the subscription's last invoice month and card.";
}
function subInvFill(id) {
  const x = subById(id); if (!x) return;
  document.getElementById('if-card').value = x.card_last4 || '';
  document.getElementById('if-usd').value = x.currency === 'USD' && x.amount != null ? x.amount : 0;
  document.getElementById('if-inr').value = x.currency !== 'USD' && x.amount != null ? x.amount : 0;
  document.getElementById('if-hint').textContent = subInvHint(x).replace(/&amp;/g, '&');
}
async function subSaveInvoice() {
  const v = x => document.getElementById(x).value;
  const rec = { subscription_id: v('if-sub'), billing_month: `${v('if-month')}-01`, invoice_number: v('if-no').trim(), invoice_date: v('if-date'),
    amount_usd: parseFloat(v('if-usd')) || 0, amount_inr: parseFloat(v('if-inr')) || 0, card_used: v('if-card').trim() || null, payment_status: v('if-status') };
  if (!rec.amount_usd && !rec.amount_inr) return subErr('Enter the USD or INR amount.');
  if (/\d{7,}/.test(rec.card_used || '')) return subErr('Only the card network and last 4 digits can be saved (e.g. Visa-2001).');
  document.getElementById('sub-m-save').disabled = true;
  const { error } = await db.from('ai_subscription_invoices').insert([rec]).select('id');
  if (error) return subErr(error.message);
  subCloseModal(); subToast(`Invoice ${rec.invoice_number} logged.`); renderSubsPage(true);
}

function subOpenCut(id) {
  const s = subById(id); if (!s) return;
  subModal('Discontinue subscription', `<p class="text-sm text-slate-600"><b>${esc(s.name)}</b> will move to Discontinued History. You can reactivate it later.</p>
    <div><label class="${subLbl}" for="cf-month">Discontinued month *</label><input id="cf-month" type="month" required value="${localDateStr().slice(0, 7)}" class="${subInp}"></div>`,
    `subSaveCut('${esc(id)}')`, 'Mark discontinued', true);
}
async function subSaveCut(id) {
  document.getElementById('sub-m-save').disabled = true;
  const { error } = await db.from('ai_subscriptions').update({ status: 'Discontinued', discontinued_month: `${document.getElementById('cf-month').value}-01` }).eq('id', id).select('id');
  if (error) return subErr(error.message);
  subCloseModal(); subToast('Marked as discontinued.'); renderSubsPage(true);
}
async function subRestore(id) {
  const s = subById(id);
  if (!s || !confirm(`Reactivate ${s.name}?`)) return;
  const { error } = await db.from('ai_subscriptions').update({ status: 'Active' }).eq('id', id).select('id');
  if (error) return alert(error.message);
  subToast(`${s.name} reactivated.`); renderSubsPage(true);
}

// Delete a subscription (Super Admin by default: "Subscriptions & Renewals → Delete").
// Its invoices and saved password go with it; the Activity Log keeps a record.
function subOpenDelete(id) {
  const s = subById(id); if (!s || !subCan('delete')) return;
  const inv = subInvOf(id), t = subSpend(inv);
  const spend = [t.usd ? subUSD(t.usd) : '', t.inr ? subINR(t.inr) : ''].filter(Boolean).join(' + ');
  subModal('Delete subscription', `<p class="text-sm text-slate-700">Delete <b>${esc(s.name)}</b> (${esc(s.platform)}, ${esc(s.status)}) permanently?</p>
    <ul class="list-disc pl-5 text-sm text-slate-600 space-y-1">
      <li>${inv.length ? `Its <b>${inv.length} invoice${inv.length === 1 ? '' : 's'}</b> (${spend || '₹0.00'}) will be deleted too, and drop out of the spend totals.` : 'It has no invoices.'}</li>
      ${subState.hasPw.has(id) ? '<li>Its saved password will be deleted.</li>' : ''}
      <li>This can't be undone. To keep its history, use <b>Cut</b> (discontinue) instead.</li></ul>
    <div><label class="${subLbl}" for="df-confirm">Type <b>DELETE</b> to confirm</label><input id="df-confirm" autocomplete="off" class="${subInp}"></div>`,
    `subSaveDelete('${esc(id)}')`, 'Delete permanently', true);
}
async function subSaveDelete(id) {
  if (document.getElementById('df-confirm').value.trim().toUpperCase() !== 'DELETE') return subErr('Type DELETE to confirm.');
  document.getElementById('sub-m-save').disabled = true;
  const s = subById(id);
  const { data, error } = await db.from('ai_subscriptions').delete().eq('id', id).select('id');
  if (error) return subErr(error.message);
  if (Array.isArray(data) && !data.length) return subErr('Not deleted: you do not have permission to delete subscriptions.');
  subState.shown.delete(id);
  subCloseModal(); subToast(`${s ? s.name : 'Subscription'} deleted.`); renderSubsPage(true);
}
