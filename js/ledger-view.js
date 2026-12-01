import { sharedRead } from './firebase-reads.js';
import { normalizeDateKey } from './date-utils.js';
import { auth, db } from './firebase-config.js';
import { collection, getDocs, query, where } from 'https://www.gstatic.com/firebasejs/10.8.1/firebase-firestore.js';
import { onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.8.1/firebase-auth.js';

export function readLedgerTransactions(user, profile) {
    if (!user || auth.currentUser?.uid !== user.uid || !profile || (profile.role !== 'admin' && !profile.branch)) throw new Error('Ledger access unavailable.');
    const base = collection(db, 'transactions');
    return sharedRead(['ledger-transactions', user.uid, profile.role, profile.branch || ''], () =>
        getDocs(profile.role === 'admin' ? base : query(base, where('branch', '==', profile.branch))));
}
const currency = value => `₹${(Number(value) || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
})}`;
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);

function belongsInLedger(transaction, kind) {
    const mode = String(transaction.mode || '').trim().toLowerCase();
    if (kind === 'cash') return mode === 'cash';
    return mode !== '' && mode !== 'cash' && mode !== 'credit';
}

function getLedgerAmounts(transaction) {
    const type = String(transaction.type || '').trim().toLowerCase();
    return {
        cashIn: type === 'receipt' ? Number(transaction.cashIn) || 0 : 0,
        cashOut: type === 'payment' || type === 'expense'
            ? Number(transaction.cashOut) || 0
            : 0
    };
}

export function initializeLedgerView(kind) {
    const prefix = kind === 'cash' ? 'cash' : 'bank';
    const root = document.getElementById(`${prefix}-ledger-module`);
    if (!root) return;

    const elements = {
        body: root.querySelector(`#${prefix}LedgerRows`),
        from: root.querySelector(`#${prefix}LedgerFrom`),
        to: root.querySelector(`#${prefix}LedgerTo`),
        type: root.querySelector(`#${prefix}LedgerType`),
        branch: root.querySelector(`#${prefix}LedgerBranch`),
        search: root.querySelector(`#${prefix}LedgerSearch`),
        count: root.querySelector(`#${prefix}LedgerCount`),
        totalIn: root.querySelector(`#${prefix}LedgerIn`),
        totalOut: root.querySelector(`#${prefix}LedgerOut`),
        balance: root.querySelector(`#${prefix}LedgerBalance`)
    };

    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
        .toISOString()
        .split('T')[0];
    elements.from.value = today;
    elements.to.value = today;

    let records = [];
    let loaded = false;
    let activeUid = null;
    let loadVersion = 0;

    function render() {
        const from = elements.from.value;
        const to = elements.to.value;
        const type = elements.type.value.toLowerCase();
        const branch = elements.branch.value;
        const term = elements.search.value.trim().toLowerCase();
        const visible = records.filter(({ data }) => {
            const date = normalizeDateKey(data.date);
            if (!date) return false;
            const searchable = `${data.name || ''} ${data.mobile || ''} ${data.txnId || ''} ${data.ref || ''} ${data.notes || ''} ${data.branch || ''}`.toLowerCase();
            return (!from || date >= from)
                && (!to || date <= to)
                && (!type || String(data.type || '').toLowerCase() === type)
                && (!branch || String(data.branch || '').toLowerCase() === branch)
                && (!term || searchable.includes(term));
        });
        visible.sort((a, b) =>
            normalizeDateKey(b.data.date).localeCompare(normalizeDateKey(a.data.date))
            || String(b.data.txnId || '').localeCompare(String(a.data.txnId || ''))
        );

        const toPaise = value => {
            if (value == null || value === '') return 0;
            const amount = Number(value);
            const paise = Math.round(amount * 100);
            return Number.isFinite(amount) && amount >= 0 && Number.isSafeInteger(paise)
                && Math.abs(amount * 100 - paise) < 0.000001 ? paise : NaN;
        };
        let inPaise = 0, outPaise = 0;
        for (const { data } of visible) {
            const type = String(data.type || '').trim().toLowerCase();
            inPaise += type === 'receipt' ? toPaise(data.cashIn) : 0;
            outPaise += ['payment', 'expense'].includes(type) ? toPaise(data.cashOut) : 0;
        }
        const validTotals = Number.isSafeInteger(inPaise) && Number.isSafeInteger(outPaise);
        elements.totalIn.textContent = validTotals ? currency(inPaise / 100) : 'Review required';
        elements.totalOut.textContent = validTotals ? currency(outPaise / 100) : 'Review required';
        elements.balance.textContent = validTotals ? currency((inPaise - outPaise) / 100) : 'Review required';
        elements.balance.title = 'Net movement of filtered transactions; excludes opening balance.';
        // Flag potential duplicates across the loaded branch-scoped ledger, including other dates.
        const referenceGroups = new Map();
        for (const { id, data } of records) {
            const ref = String(data.ref || '').trim().toLowerCase();
            if (!ref || ['auto-bill', 'cash', 'na', 'n/a', '-'].includes(ref)) continue;
            const key = JSON.stringify([String(data.branch || '').trim().toLowerCase(), String(data.type || '').trim().toLowerCase(), String(data.mode || '').trim().toLowerCase(), ref]);
            const group = referenceGroups.get(key) || [];
            group.push(id);
            referenceGroups.set(key, group);
        }
        const suspected = new Set([...referenceGroups.values()].filter(group => group.length > 1).flat());
        const flagged = visible.filter(item => suspected.has(item.id)).length;
        elements.count.textContent = `${visible.length} record${visible.length === 1 ? '' : 's'}${flagged ? ' · ' + flagged + ' repeated-reference records — review required' : ''}`;
        elements.count.title = flagged ? 'Repeated references are potential duplicates, not confirmed duplicates. Totals include all records.' : '';

        if (!visible.length) {
            elements.body.innerHTML = `<tr><td colspan="7" class="empty">${records.length ? 'No transactions match these filters.' : `No ${kind} transactions found.`}</td></tr>`;
            return;
        }
        elements.body.innerHTML = visible.map(({ id, data }) => {
            const amounts = getLedgerAmounts(data);
            return `<tr>
            <td><strong>${escapeHtml(data.date || '—')}</strong><br><span style="color:#64748b;font-size:10px">${escapeHtml(data.txnId || '—')}</span></td>
            <td><strong>${escapeHtml(data.name || '—')}</strong><br><span style="color:#64748b;font-size:11px">${escapeHtml(data.mobile || '—')}</span></td>
            <td>${escapeHtml(data.branch || 'Unassigned')}</td>
            <td><span class="tag">${escapeHtml(data.type || 'Transaction')}</span><br><span style="color:#64748b;font-size:11px">${escapeHtml(data.mode || '—')}</span></td>
            <td style="text-align:right" class="amount-in">${amounts.cashIn > 0 ? currency(amounts.cashIn) : '—'}</td>
            <td style="text-align:right" class="amount-out">${amounts.cashOut > 0 ? currency(amounts.cashOut) : '—'}</td>
            <td>${escapeHtml([data.ref, data.notes, suspected.has(id) ? 'Repeated reference — review' : ''].filter(Boolean).join(' · ') || '—')}</td>
        </tr>`;
        }).join('');
    }

    const previousClear = window.clearLedgerFilters;
    window.clearLedgerFilters = requestedKind => {
        if (requestedKind !== kind) return previousClear?.(requestedKind);
        elements.from.value = '';
        elements.to.value = '';
        elements.type.value = '';
        elements.branch.value = '';
        elements.search.value = '';
        render();
    };
    window.openView = target => {
        if (target === 'view-transaction') window.switchView(target, null);
    };

    [elements.from, elements.to, elements.type, elements.branch, elements.search].forEach(control => {
        control.addEventListener(control === elements.search ? 'input' : 'change', render);
    });

    async function loadLedger(user, force = false) {
        if (!user) {
            ++loadVersion; activeUid = null; loaded = false; records = [];
            render();
            elements.body.innerHTML = '<tr><td colspan="7" class="empty error">Sign in to view ledger transactions.</td></tr>';
            return;
        }
        if (!force && loaded && activeUid === user.uid) return;
        activeUid = user.uid;
        const version = ++loadVersion;
        records = []; render();
        loaded = true;
        elements.body.innerHTML = '<tr><td colspan="7" class="empty">Loading transactions…</td></tr>';
        try {
            const currentUser = window.currentUser;
            if (!currentUser) throw new Error('User profile is not ready. Reopen this ledger in a moment.');
            const snapshot = await readLedgerTransactions(user, currentUser);
            if (version !== loadVersion || auth.currentUser?.uid !== user.uid) return;
            records = snapshot.docs
                .map(document => ({ id: document.id, data: document.data() }))
                .filter(record => belongsInLedger(record.data, kind) && ['receipt','payment','expense'].includes(String(record.data.type || '').trim().toLowerCase()));
            const branches = [...new Set(records.map(record => String(record.data.branch || '').trim()).filter(Boolean))]
                .sort((a, b) => a.localeCompare(b));
            const selectedBranch = elements.branch.value;
            while (elements.branch.options.length > 1) elements.branch.remove(1);
            branches.forEach(name => {
                const option = document.createElement('option');
                option.value = name.toLowerCase();
                option.textContent = name;
                elements.branch.appendChild(option);
            });
            if ([...elements.branch.options].some(option => option.value === selectedBranch)) {
                elements.branch.value = selectedBranch;
            }
            render();
        } catch (error) {
            if (version !== loadVersion || auth.currentUser?.uid !== user.uid) return;
            loaded = false;
            console.error(`Could not load ${kind} ledger:`, error);
            elements.body.innerHTML = `<tr><td colspan="7" class="empty error">${escapeHtml(error.message || 'Unable to load transactions. Check Firestore permissions.')}</td></tr>`;
        }
    }
    const refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.className = 'ledger-btn';
    refresh.textContent = 'Refresh';
    refresh.addEventListener('click', async () => {
        refresh.disabled = true;
        try { await loadLedger(auth.currentUser, true); }
        finally { refresh.disabled = false; }
    });
    root.querySelector('.head-actions')?.prepend(refresh);
    // Retry a failed initial load when the cached module becomes visible again.
    const view = root.closest('.view-section');
    if (view) {
        const observer = new MutationObserver(() => {
            if (view.classList.contains('active') && !loaded && auth.currentUser) {
                void loadLedger(auth.currentUser);
            }
        });
        observer.observe(view, { attributes: true, attributeFilter: ['class'] });
    }
    window.addEventListener('care:transactions-changed', () => {
        ++loadVersion;
        loaded = false;
        records = [];
        render();
        if (view?.classList.contains('active') && auth.currentUser) {
            void loadLedger(auth.currentUser, true);
        }
    });
    // Refresh on returning to a visible ledger after a bounded interval.
    let lastForegroundCheck = Date.now();
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || !view?.classList.contains('active') || !auth.currentUser) return;
        if (Date.now() - lastForegroundCheck < 60000) return;
        lastForegroundCheck = Date.now();
        void loadLedger(auth.currentUser, true);
    });
    onAuthStateChanged(auth, user => loadLedger(user));
}
