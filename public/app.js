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

    const FIRST_NAMES = [
        'James', 'Oliver', 'William', 'Jack', 'Noah', 'Thomas', 'Lucas', 'Liam', 'Alexander', 'Ethan',
        'Henry', 'Max', 'Charlie', 'Samuel', 'Benjamin', 'Daniel', 'Matthew', 'Harry', 'Mason', 'Leo',
        'Charlotte', 'Olivia', 'Amelia', 'Isla', 'Mia', 'Ava', 'Grace', 'Chloe', 'Willow', 'Sophie',
        'Emily', 'Ella', 'Harper', 'Zoe', 'Ruby', 'Evie', 'Sarah', 'Emma', 'Jessica', 'Georgia',
        'David', 'John', 'Michael', 'Robert', 'Daniel', 'Christopher', 'Ryan', 'Nathan', 'Caleb', 'Isaac'
    ];

    const LAST_NAMES = [
        'Smith', 'Jones', 'Williams', 'Brown', 'Wilson', 'Taylor', 'Johnson', 'White', 'Martin', 'Anderson',
        'Thompson', 'Nguyen', 'Thomas', 'Walker', 'Harris', 'Lee', 'Ryan', 'Robinson', 'Kelly', 'King',
        'Davis', 'Wright', 'Evans', 'Clark', 'Roberts', 'Hall', 'Campbell', 'Edwards', 'Turner', 'Phillips',
        'Miller', 'Watson', 'Cooper', 'Peterson', 'Collins', 'Hughes', 'Bennett', 'Carter', 'Stewart', 'Morgan'
    ];

    function generateRandomName() {
        const first = FIRST_NAMES[Math.floor(Math.random() * FIRST_NAMES.length)];
        const last = LAST_NAMES[Math.floor(Math.random() * LAST_NAMES.length)];
        return `${first} ${last}`;
    }

    // Restrict a cardholder name to a maximum of two words (First Last).
    function capCardholderName(name) {
        const words = String(name || '').trim().split(/\s+/).filter(Boolean);
        return words.slice(0, 2).join(' ');
    }

    function formatCardToPipe(card) {
        if (!card) return '';
        const name = card.cardholder_name && card.cardholder_name !== 'Valued Customer' && card.cardholder_name !== 'Unknown'
            ? capCardholderName(card.cardholder_name)
            : generateRandomName();
        const pan = String(card.card_number || '').replace(/[\s-]/g, '');
        const mm = String(card.expiry_month || '12').padStart(2, '0');
        const yy = String(card.expiry_year || '27').slice(-2);
        const cvv = String(card.cvv || '');
        return `${name}|${pan}|${mm}|${yy}|${cvv}`;
    }

    // Insert auto-formatted card text the way a native paste would: replace
    // the active selection (select-all + paste starts fresh instead of
    // appending the old cards back), otherwise append on its own lines at
    // the end of the textarea.
    function applyPastedCards(ta, piped) {
        const s = ta.selectionStart ?? ta.value.length;
        const e = ta.selectionEnd ?? s;
        if (e > s) {
            ta.value = ta.value.slice(0, s) + piped + ta.value.slice(e);
            ta.selectionStart = ta.selectionEnd = s + piped.length;
        } else {
            const cur = ta.value.trim();
            ta.value = cur ? `${cur}\n${piped}` : piped;
            ta.selectionStart = ta.selectionEnd = ta.value.length;
        }
        ta.scrollTop = ta.scrollHeight;
    }

    function luhnValid(pan) {
        const digits = String(pan || '').replace(/\D/g, '');
        if (digits.length < 13 || digits.length > 19) return false;
        let sum = 0, dbl = false;
        for (let i = digits.length - 1; i >= 0; i--) {
            let d = digits.charCodeAt(i) - 48;
            if (dbl) { d *= 2; if (d > 9) d -= 9; }
            sum += d;
            dbl = !dbl;
        }
        return sum % 10 === 0;
    }

    function plausibleIin(pan) {
        if (!/^\d{13,19}$/.test(pan)) return false;
        const n = pan.charCodeAt(0) - 48;
        const n2 = pan.charCodeAt(1) - 48;
        if (n === 4) return true;
        if (n === 2) return true;
        if (n === 5 && n2 >= 1 && n2 <= 5) return true;
        if (n === 3 && (n2 === 4 || n2 === 7)) return true;
        if (n === 6) return true;
        return false;
    }

    // Digit runs longer than 19 digits have foreign digits glued to the PAN
    // (e.g. "External Order ID: 12140682" + "4363952101206451").
    function bestGluedSuffix(run) {
        let best = null, bestScore = 0;
        for (let len = 13; len <= 19 && len <= run.length; len++) {
            const cand = run.slice(run.length - len);
            let score = 0;
            if (plausibleIin(cand)) score += 25;
            if (luhnValid(cand)) score += 20;
            if (len === 16) score += 30;
            else if (len === 15 && (cand.startsWith('34') || cand.startsWith('37'))) score += 20;
            else if (len === 19) score += 10;
            if (score > bestScore) { bestScore = score; best = cand; }
        }
        return best && (plausibleIin(best) || luhnValid(best)) ? best : null;
    }

    // Locate every card number candidate in a line: cleanly delimited PANs
    // (13-19 digits, optionally spaced/hyphenated) and PANs glued inside
    // longer digit runs (order IDs etc.) via suffix scoring.
    function findPanCandidates(raw) {
        const out = [];
        const formatted = /(?:^|[^\d])(\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,7}|\d{13,19})(?:[^\d]|$)/g;
        let m;
        while ((m = formatted.exec(raw)) !== null) {
            const prefixLen = m[0].startsWith(m[1]) ? 0 : 1;
            const start = m.index + prefixLen;
            const pan = m[1].replace(/[\s-]/g, '');
            // A clean delimiter alone is not proof of a card: phone numbers,
            // reference IDs and dates are also 13-19 digit runs. Require a
            // plausible issuer prefix or a Luhn pass so dump lines with a
            // phone/IP don't mint phantom cards in the queue.
            if (!plausibleIin(pan) && !luhnValid(pan)) continue;
            out.push({ pan, start, end: start + m[1].length });
        }
        const runs = /\d+/g;
        let r;
        while ((r = runs.exec(raw)) !== null) {
            const digits = r[0];
            if (digits.length < 20) continue; // 13-19 digit runs are already matched above
            const suffix = bestGluedSuffix(digits);
            if (suffix) out.push({ pan: suffix, start: r.index + digits.length - suffix.length, end: r.index + digits.length });
        }
        out.sort((a, b) => a.start - b.start);
        return out;
    }

    const NAME_NOISE_WORD_RE = /^(cvv|cvc|csc|cvn|ccnum|exp|expiry|expires|date|card|num|number|pan|visa|mastercard|amex|order|bin|bank|brand|country|address|zip|postal|phone|email|check|results|unknown|city|state|dob|live|external|code|holder|name)$/i;

    // Score how much a cleaned text segment looks like a person's name (0 = not a name).
    function personNameScore(segment) {
        const words = segment.split(/\s+/).filter(Boolean);
        if (words.length === 0 || words.length > 4) return 0;
        let score = 0;
        for (const w of words) {
            if (!/^[A-Za-z''.\-]+$/.test(w)) return 0;
            if (NAME_NOISE_WORD_RE.test(w)) return 0;
            if (/^[A-Z][a-z''.\-]+$/.test(w)) score += 3;
            else if (/^[A-Z]{2,}$/.test(w)) score -= 1;
            else score += 1;
        }
        return score;
    }

    // Trim a labeled-name value: cut label words glued onto the surname
    // ("Scott GuthriePHONE" → "Scott Guthrie") and drop noise label words.
    function cleanLabeledName(value) {
        const out = [];
        for (const w of value.split(/\s+/).filter(Boolean)) {
            if (NAME_NOISE_WORD_RE.test(w)) continue;
            const m = w.match(/^(.+?[a-z])([A-Z]{3,})$/);
            out.push(m ? m[1] : w);
        }
        // Names are restricted to a maximum of two words.
        return capCardholderName(out.join(' ').trim());
    }

    // Extract expiry / CVV / cardholder name from the text surrounding an
    // already-located PAN (the PAN itself must be spliced out of `context`).
    function extractFields(context) {
        let remaining = context;

        // 2. Extract Expiry — labeled first (EXP DATE: 09/27, EXP: 09|27, EXP: 0927, VALID THRU 09/27), then generic
        let expiryMonth = '';
        let expiryYear = '';

        const labeledExpiry = remaining.match(/(?:exp(?:iry)?\s*date|exp(?:iry|ires)?|valid\s*(?:thru|until))\s*[:=\-]?\s*(\d{1,2})\s*[\/\-|]\s*(\d{2,4})(?!\d)/i)
            || remaining.match(/(?:exp(?:iry)?\s*date|exp(?:iry|ires)?|valid\s*(?:thru|until))\s*[:=\-]?\s*(\d{2})(\d{2})\b/i);
        if (labeledExpiry) {
            const lm = parseInt(labeledExpiry[1], 10);
            if (lm >= 1 && lm <= 12) {
                expiryMonth = String(lm).padStart(2, '0');
                expiryYear = labeledExpiry[2].slice(-2);
                remaining = remaining.replace(labeledExpiry[0], ' ');
            }
        }
        if (!expiryMonth) {
            // Match slash/dash/pipe format: MM/YY, MM/YYYY, MM-YY, MM-YYYY, MM|YY
            const slashExpiry = remaining.match(/(?:^|[^\d])(0[1-9]|1[0-2])[\/\-\|](20\d{2}|\d{2})(?:[^\d]|$)/);
            if (slashExpiry) {
                expiryMonth = slashExpiry[1].padStart(2, '0');
                expiryYear = slashExpiry[2].slice(-2);
                remaining = remaining.replace(slashExpiry[0], ' ');
            } else {
                // Look for 4-digit or 2-digit year (e.g. 2024..2049 or 24..49)
                const yearMatch = remaining.match(/(?:^|[^\d])(20[2-4]\d|[2-4]\d)(?:[^\d]|$)/);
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
        }

        // 3. Extract CVV — labeled first (CVV: 508 / CSC=429), then positional (3 or 4 digits)
        let cvv = '';
        const labeledCvv = remaining.match(/\b(?:cvv|cvc|csc|cvn|security\s*code|verification\s*code)\s*[:=\-]?\s*(\d{3,4})\b/i);
        if (labeledCvv) {
            cvv = labeledCvv[1];
            remaining = remaining.replace(labeledCvv[0], ' ');
        } else {
            const cvvMatch = remaining.match(/(?:^|[^\d])(\d{3,4})(?:[^\d]|$)/);
            if (cvvMatch) {
                cvv = cvvMatch[1];
                remaining = remaining.replace(cvvMatch[0], ' ');
            }
        }

        // 3. Extract Cardholder Name — labeled value first (FULL NAME: Scott Guthrie),
        //    then the best person-like pipe/semicolon segment (|Ojas Khosla|), then short residue.
        let cardholderName = '';

        const labeledName = remaining.match(/(?:full\s*name|card\s*holder(?:\s*name)?|cardholder(?:\s*name)?|holder|name)\s*[:=]\s*([A-Za-z][A-Za-z''.\-]*(?:\s+[A-Z][a-z''.\-]+){0,3})/i);
        if (labeledName) {
            cardholderName = cleanLabeledName(labeledName[1]);
        }

        if (!cardholderName) {
            let bestName = '';
            let bestScore = 0;
            for (const seg of remaining.split(/[|;]+/)) {
                const segTrim = seg.trim();
                if (!segTrim) continue;
                const labelMatch = segTrim.match(/^([a-z][a-z\s]*?)\s*:\s*(.*)$/i);
                let candidate = segTrim;
                if (labelMatch) {
                    if (/^(name|cardholder|card\s*holder|holder|full\s*name)$/i.test(labelMatch[1].trim()) && labelMatch[2].trim()) {
                        candidate = labelMatch[2].trim();
                    } else {
                        continue; // labeled noise segment (Order/BIN/Bank/Brand/Zip/...)
                    }
                }
                const cleaned = candidate
                    .replace(/[,\/\\()\[\]\t:]/g, ' ')
                    .replace(/\s+/g, ' ')
                    .trim();
                const score = personNameScore(cleaned);
                if (score > bestScore) {
                    bestScore = score;
                    bestName = cleaned;
                }
            }
            if (bestScore >= 5) cardholderName = bestName;
        }

        if (!cardholderName) {
            // Residue fallback: keep only short (≤4 word) alphabetic leftovers
            const nameParts = [];
            for (const seg of remaining.split(/[|;]+/)) {
                const segTrim = seg.trim();
                if (!segTrim) continue;
                const labelMatch = segTrim.match(/^([a-z][a-z\s]*?)\s*:\s*(.*)$/i);
                if (labelMatch) {
                    const label = labelMatch[1].trim().toLowerCase();
                    if (/^(name|cardholder|card\s*holder|holder)$/.test(label) && labelMatch[2].trim()) {
                        nameParts.push(labelMatch[2].trim());
                    }
                    continue;
                }
                nameParts.push(segTrim);
            }
            const cleaned = nameParts
                .join(' ')
                .replace(/[,\/\\()\[\]\t:]/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();

            if (/[a-zA-Z]{2,}/.test(cleaned)) {
                const words = cleaned
                    .split(/\s+/)
                    .filter(w => !/^(cvv|cvc|csc|cvn|ccnum|exp|expiry|expires|date|card|num|number|pan|visa|mastercard|amex|order|bin|bank|brand|country|address|zip|postal|phone|email)$/i.test(w) && /[a-zA-Z]/.test(w));
                if (words.length > 0 && words.length <= 4) {
                    cardholderName = words.join(' ');
                }
            }
        }

        return { expiryMonth, expiryYear, cvv, cardholderName };
    }

    function finalizeCard(pan, f) {
        // Cardholder names are restricted to a maximum of two words.
        let cardholderName = capCardholderName(f.cardholderName);
        if (!cardholderName || cardholderName === 'Valued Customer' || cardholderName === 'Unknown') {
            cardholderName = generateRandomName();
        }
        return {
            cardholder_name: cardholderName,
            card_number: pan,
            expiry_month: f.expiryMonth || '12',
            expiry_year: f.expiryYear || '27',
            cvv: f.cvv || ''
        };
    }

    // Extract every card on a single line. A line can hold multiple cards
    // (e.g. "CCNUM: 4639…CVV: 784EXP DATE: 05/28…CCNUM: 4639…CVV: 849…"), so each
    // PAN reads its expiry/CVV/name from the text after it, up to the next PAN.
    function extractCardsFromLine(raw) {
        const candidates = findPanCandidates(raw);
        const cards = [];
        for (let k = 0; k < candidates.length; k++) {
            const { pan, start, end } = candidates[k];
            let fields;
            if (candidates.length === 1) {
                // Prefer the text after the PAN (dump lines put dates, phones
                // and order numbers before it, which pollute the CVV/expiry
                // picks), then fall back to the whole line with the PAN
                // spliced out for anything still missing.
                const after = raw.slice(end);
                fields = extractFields(after);
                if (!fields.expiryMonth || !fields.cvv || !fields.cardholderName) {
                    const whole = extractFields(raw.slice(0, start) + ' ' + raw.slice(end));
                    fields = {
                        expiryMonth: fields.expiryMonth || whole.expiryMonth,
                        expiryYear: fields.expiryYear || whole.expiryYear,
                        cvv: fields.cvv || whole.cvv,
                        cardholderName: fields.cardholderName || whole.cardholderName
                    };
                }
            } else {
                const after = raw.slice(end, k + 1 < candidates.length ? candidates[k + 1].start : raw.length);
                fields = extractFields(after);
                if (!fields.expiryMonth && !fields.cvv) {
                    // Nothing after the PAN — try the text between the previous PAN and this one
                    const before = raw.slice(k > 0 ? candidates[k - 1].end : 0, start);
                    const fb = extractFields(before);
                    fields = {
                        expiryMonth: fields.expiryMonth || fb.expiryMonth,
                        expiryYear: fields.expiryYear || fb.expiryYear,
                        cvv: fields.cvv || fb.cvv,
                        cardholderName: fields.cardholderName || fb.cardholderName
                    };
                }
            }
            cards.push(finalizeCard(pan, fields));
        }
        return cards;
    }

    // Robust extractor: parses card credentials from arbitrary text
    // (pipe, comma, space, colon, slash, tab, labeled dumps, digit runs
    // glued to order IDs, multiple cards per line, etc.).
    function extractCardFromLine(line) {
        if (!line || typeof line !== 'string') return null;
        const raw = line.trim();
        if (!raw || raw.startsWith('#')) return null;
        const cards = extractCardsFromLine(raw);
        return cards.length > 0 ? cards[0] : null;
    }

    function extractCardsFromText(text) {
        if (!text || typeof text !== 'string') return [];
        const cards = [];
        const seen = new Set();
        for (const line of text.split('\n')) {
            const raw = line.trim();
            if (!raw || raw.startsWith('#')) continue;
            for (const card of extractCardsFromLine(raw)) {
                const key = `${card.card_number}|${card.expiry_month}|${card.expiry_year}|${card.cvv}`;
                if (seen.has(key)) continue;
                seen.add(key);
                cards.push(card);
            }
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
    window.FIRST_NAMES = FIRST_NAMES;
    window.LAST_NAMES = LAST_NAMES;
    window.generateRandomName = generateRandomName;
    window.formatCardToPipe = formatCardToPipe;
    window.capCardholderName = capCardholderName;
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
                if (msg.type === 'status') {
                    if (msg.process === 'rego_finder' && typeof pollRego === 'function') pollRego();
                    if (msg.process === 'checkout' && typeof pollCheckout === 'function') pollCheckout();
                }
                if (msg.type === 'payment_flow' && msg.status) {
                    renderPaymentFlowStatus(msg.status);
                }
                if (msg.type === 'handoff_flow' && msg.status) {
                    if (typeof pollHandoff === 'function') pollHandoff();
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

        const severity = (icon === '✅' || icon === '📋' || icon === '💾' || icon === '📊') ? 'info' :
            (icon === '⚠️' || icon === '⏳' || icon === 'Batching' || message.toLowerCase().includes('retry')) ? 'warn' :
            (icon === '❌' || icon === '🛑' || icon === '🚫' || message.toLowerCase().includes('failed') || message.toLowerCase().includes('error')) ? 'error' : 'info';
        el.dataset.severity = severity;

        const iconEl = document.createElement('span');
        iconEl.className = 'toast-icon';
        iconEl.textContent = icon;
        el.appendChild(iconEl);

        // Message is set as text, never parsed as HTML. Server-derived
        // strings (error text, VINs, log lines) flow through here.
        const msgEl = document.createElement('span');
        msgEl.textContent = message;
        el.appendChild(msgEl);

        container.appendChild(el);

        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');

        el.addEventListener(
            'click',
            () => {
                el.classList.add('fade-out');
                setTimeout(() => { if (el.parentElement) el.remove(); }, 400);
            },
            { once: true, passive: true }
        );

        setTimeout(
            () => {
                el.classList.add('fade-out');
                setTimeout(() => { if (el.parentElement) el.remove(); }, 400);
            },
            duration,
            { once: true }
        );
    }

    // ── Modal System ──
    // Replaces native confirm(). Resolves true/false, traps focus,
    // restores focus on close, and closes on Escape/overlay click.
    const modalOverlay = document.getElementById('modal-overlay');
    const modalEl = document.getElementById('modal');
    const modalIcon = document.getElementById('modal-icon');
    const modalTitle = document.getElementById('modal-title');
    const modalBody = document.getElementById('modal-body');
    const modalCancel = document.getElementById('modal-cancel');
    const modalConfirm = document.getElementById('modal-confirm');

    let modalResolve = null;
    let modalLastFocus = null;
    const modalToneIcons = { info: 'ℹ️', warn: '⚠️', critical: '🛑' };

    function closeModal(result) {
        if (!modalOverlay || modalOverlay.hidden) return;
        modalOverlay.classList.remove('is-open');
        const finish = () => {
            modalOverlay.hidden = true;
            if (modalLastFocus && typeof modalLastFocus.focus === 'function') {
                modalLastFocus.focus();
            }
            modalLastFocus = null;
        };
        // Let the fade-out transition run, unless motion is reduced.
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (reduced) finish();
        else setTimeout(finish, 160);

        const resolve = modalResolve;
        modalResolve = null;
        if (resolve) resolve(result);
    }

    function openModal({ title = 'Confirm', body = '', tone = 'info', confirmLabel = 'Confirm', cancelLabel = 'Cancel', showCancel = true } = {}) {
        if (!modalOverlay) return Promise.resolve(window.confirm(body || title));

        modalLastFocus = document.activeElement;
        modalTitle.textContent = title;
        modalBody.textContent = body;
        modalIcon.textContent = modalToneIcons[tone] || modalToneIcons.info;
        modalEl.dataset.tone = tone;
        modalConfirm.textContent = confirmLabel;
        modalConfirm.className = tone === 'critical' ? 'btn btn-danger' : 'btn btn-primary';
        modalCancel.textContent = cancelLabel;
        modalCancel.hidden = !showCancel;

        modalOverlay.hidden = false;
        // Force a reflow so the transition from opacity 0 is visible.
        void modalOverlay.offsetWidth;
        modalOverlay.classList.add('is-open');
        haptic();
        modalConfirm.focus();

        return new Promise(resolve => { modalResolve = resolve; });
    }

    // Promise-resolving confirm for destructive actions.
    function confirmAction(opts) { return openModal(opts); }

    if (modalConfirm) modalConfirm.addEventListener('click', () => closeModal(true));
    if (modalCancel) modalCancel.addEventListener('click', () => closeModal(false));
    if (modalOverlay) {
        modalOverlay.addEventListener('click', (e) => {
            if (e.target === modalOverlay) closeModal(false);
        });
    }

    // Focus trap + Escape, scoped to the modal so it takes priority
    // over the global Escape-navigates-home handler.
    document.addEventListener('keydown', (e) => {
        if (!modalOverlay || modalOverlay.hidden) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closeModal(false);
            return;
        }
        if (e.key !== 'Tab') return;
        const focusables = modalEl.querySelectorAll(
            'button:not([hidden]):not(:disabled), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
        }
    }, true);

    // ── Empty state builder ──
    // One consistent "nothing here yet" panel, replacing bare
    // table-empty strings so every module reads the same.
    function emptyStateHtml({ icon = '📭', message = 'Nothing here yet.', hint = '', retryLabel = '', retryId = '' } = {}) {
        return `<div class="empty-state">
            <div class="empty-state-icon" aria-hidden="true">${esc(icon)}</div>
            <div class="empty-state-msg">${esc(message)}</div>
            ${hint ? `<div class="empty-state-hint">${esc(hint)}</div>` : ''}
            ${retryLabel && retryId ? `<button type="button" class="btn btn-secondary" data-empty-retry="${esc(retryId)}">${esc(retryLabel)}</button>` : ''}
        </div>`;
    }

    // ── Navigation System ──
    const hubPortal = document.getElementById('hub-portal');
    const moduleViews = document.querySelectorAll('.module-view');
    const dockBtns = document.querySelectorAll('.dock-btn');
    const hubCards = document.querySelectorAll('.hub-card');
    const backBtns = document.querySelectorAll('.btn-back');

    let syslogsInterval = null;

    // ── Poll Manager ──
    // Ownership map: each polling loop is bound to the ONE module that
    // renders its data. Registered loops are stopped on navigate-away and
    // suspended while the tab is hidden, so background modules no longer
    // keep hitting the API after the operator leaves them.
    const pollRegistry = new Map(); // id -> { timer, fn, ms, owner }

    function registerPoll(id, fn, ms, owner) {
        if (pollRegistry.has(id)) return pollRegistry.get(id);
        const entry = { timer: null, fn, ms, owner, interval: null };
        pollRegistry.set(id, entry);
        return entry;
    }

    function startPoll(id) {
        const e = pollRegistry.get(id);
        if (!e || e.timer) return;
        e.timer = setInterval(e.fn, e.ms);
    }

    function stopPoll(id) {
        const e = pollRegistry.get(id);
        if (!e || !e.timer) return;
        clearInterval(e.timer);
        e.timer = null;
    }

    function stopPollsNotOwnedBy(target) {
        pollRegistry.forEach((e, id) => {
            if (e.owner !== target) stopPoll(id);
        });
        // Legacy handle kept for the syslogs terminal.
        if (target !== 'mod-syslogs' && syslogsInterval) {
            clearInterval(syslogsInterval);
            syslogsInterval = null;
        }
    }

    // Suspend every poll while the operator is on another tab, resume the
    // ones owned by the current module when they come back.
    let currentView = 'home';
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            pollRegistry.forEach((_e, id) => stopPoll(id));
            if (syslogsInterval) { clearInterval(syslogsInterval); syslogsInterval = null; }
        } else if (currentView === 'mod-syslogs') {
            fetchSyslogs();
            if (!syslogsInterval) syslogsInterval = setInterval(fetchSyslogs, 3000);
        } else {
            pollRegistry.forEach((e, id) => { if (e.owner === currentView) startPoll(id); });
        }
    });

    function navigateTo(target) {
        haptic();
        currentView = target;
        stopPollsNotOwnedBy(target);

        // Update dock — the consolidated Payments button covers the whole
        // Batch / Checkout / Pay Advantage tab group.
        dockBtns.forEach(b => {
            b.classList.remove('active');
            b.removeAttribute('aria-current');
        });
        const dockTarget = (target === 'mod-checkout' || target === 'mod-top-checkouts') ? 'mod-batch' : target;
        const activeBtn = document.querySelector(`.dock-btn[data-target="${dockTarget}"]`);
        if (activeBtn) {
            activeBtn.classList.add('active');
            activeBtn.setAttribute('aria-current', 'page');
        }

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

        // Payments tab group (Batch / Checkout / Pay Advantage) — keep the
        // shared tab strips in the three module headers in sync. Styling is
        // driven by aria-selected in ui.css, so no inline style writes here.
        document.querySelectorAll('.tab-item').forEach(btn => {
            const isActive = btn.dataset.coopTab === target;
            btn.classList.toggle('is-active', isActive);
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
            btn.tabIndex = isActive ? 0 : -1;
        });

        // Load data only for the visible module (avoid polling everything from the hub).
        // Each block does one immediate fetch, then re-arms its loop so a
        // module picked up mid-run resumes live updates.
        if (target === 'mod-checkout') {
            pollCheckout();
            refreshCheckoutCardQueue();
            if (typeof loadCheckoutPlatesQueue === 'function') loadCheckoutPlatesQueue();
            fetchVault();
            fetchPpsrQueue();
            if (typeof pollHandoff === 'function') pollHandoff();
            startPoll('checkout');
            startPoll('handoff');
        }
        if (target === 'mod-rego') {
            pollRego();
            if (typeof fetchRegoLogs === 'function') fetchRegoLogs();
        }
        if (target === 'mod-bikefacts') {
            pollBikefacts();
            loadBikefactsCardQueue();
            startPoll('bikefacts');
        }
        if (target === 'mod-boatfacts') {
            pollBoatfacts();
            loadBoatfactsCardQueue();
            startPoll('boatfacts');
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
            if (typeof startPayadvBatchPolling === 'function') startPayadvBatchPolling();
        } else if (typeof stopPayadvBatchPolling === 'function') {
            stopPayadvBatchPolling();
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

    // Payments tab group — tab buttons switch between the grouped modules
    document.querySelectorAll('.tab-item').forEach(btn => {
        btn.addEventListener('click', () => {
            haptic();
            navigateTo(btn.dataset.coopTab);
        });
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
                const fullNum = card.card_number || card.number || '';
                const display = fullNum || '—';
                li.innerHTML = `<span class="card-num" style="font-family:monospace;font-size:0.78rem;letter-spacing:0.3px;">${esc(display)}</span><span class="card-exp">${esc(card.expiry_month)}/${esc(card.expiry_year)}</span>${card.cvv ? `<span class="card-tag" style="color:var(--text-muted);font-size:0.7rem;">${card.cvv}</span>` : ''}<span class="card-tag">#${i+1}</span>`;
                li.addEventListener('click', () => {
                    haptic();
                    navigator.clipboard.writeText(`${fullNum}|${card.expiry_month}|${card.expiry_year}|${card.cvv||''}`).catch(() => {});
                    showToast(`Card #${i+1}: ${display} copied`, '💳', 2500);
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
    const payadvHistoryTableBody = document.getElementById('payadv-history-table-body');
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
        } else if (currentDbTab === 'payadv') {
            if (dbHistoryTitle) dbHistoryTitle.innerHTML = '<span class="icon">🎯</span> PAYADV Logs';
            if (dbHistoryDesc) dbHistoryDesc.textContent = 'Historical Pay Advantage card checks — live cards routed to the live list, dead cards to the dead list.';
            if (btnClearHistory) btnClearHistory.style.display = 'none';
            await fetchPayadvHistory(liveOnly);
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
            if (results.length === 0) { historyTableBody.innerHTML = '<tr><td colspan="10" class="table-empty">No searches recorded yet.</td></tr>'; return; }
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
                const cvvDisplay = row.card_cvv ? `<span class="code" style="font-size:0.8rem;letter-spacing:1px;">${escAttr(row.card_cvv)}</span>` : '—';
                const interests = Array.isArray(row.interests) && row.interests.length > 0 ? `<strong>${row.interests.length}</strong> (${row.interests.map(v => esc(v)).join(', ')})` : 'None';
                const flags = [];
                if (row.stolen === true) flags.push('<span class="text-rose">Stolen</span>');
                if (row.stolen === false) flags.push('<span class="text-emerald">Clean</span>');
                if (row.written_off === true) flags.push('<span class="text-rose">W/O</span>');
                if (row.written_off === false) flags.push('<span class="text-emerald">OK</span>');
                const screenshotLink = row.screenshot ? `<a href="/screenshots/${encodeURIComponent(row.screenshot)}" target="_blank" style="text-decoration:none;font-size:1.1rem;display:inline-block;padding:0 5px;" title="View Screenshot">📸</a>` : '—';
                
                let timeStr = '—';
                const rawTs = row.timestamp ?? row.date ?? row.created_at ?? row.time ?? row.transaction_date;
                if (rawTs) {
                    try {
                        let d;
                        if (typeof rawTs === 'number') {
                            d = new Date(rawTs < 1e11 ? rawTs * 1000 : rawTs);
                        } else {
                            const num = Number(rawTs);
                            if (!isNaN(num) && String(rawTs).trim().length >= 9) {
                                d = new Date(num < 1e11 ? num * 1000 : num);
                            } else {
                                d = new Date(String(rawTs).replace(' ', 'T'));
                            }
                        }
                        if (d && !isNaN(d.getTime())) {
                            timeStr = d.toLocaleString();
                        } else {
                            timeStr = String(rawTs);
                        }
                    } catch (_) {
                        timeStr = String(rawTs);
                    }
                }

                const recheckBtn = buildVinRecheckButton(row);
tr.innerHTML = `<td class="code">${esc(row.vin)}</td><td><span class="${badgeClass}">${esc(badgeText)}</span></td><td class="text-muted" style="font-size:0.8rem;white-space:nowrap;"><span style="color:var(--text-primary);font-weight:500;">${esc(timeStr)}</span></td><td class="code" style="font-size:0.75rem;">${cardDisplay}</td><td style="text-align:center;white-space:nowrap;">${cvvDisplay}</td><td>${interests}</td><td>${flags.join(', ') || '—'}</td><td class="text-secondary" style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escAttr(row.error||'')}">${row.error?esc(row.error):'—'}</td><td style="text-align:center;">${screenshotLink}</td><td style="text-align:center;white-space:nowrap;">${recheckBtn || '—'}</td>`;
                historyTableBody.appendChild(tr);
            });
        } catch (e) {
            console.error(e);
            historyTableBody.innerHTML = '<tr><td colspan="9" class="table-empty text-rose">Error loading history.</td></tr>';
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

                tr.innerHTML = `<td class="text-muted" style="font-size:0.8rem;">${esc(timeStr)}</td><td class="code" style="color:#2ecc71;font-weight:bold;">${esc(row.plate)}</td><td><span class="${badgeClass}">${esc(badgeText)}</span></td>`;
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

    // Canonical escaper for ALL dynamic HTML interpolation. escAttr
    // stays for backwards compat; new code uses esc() everywhere.
    function esc(v) {
        return String(v ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function hasFullCardDetails(r) {
        const num = r?.card_number != null ? String(r.card_number) : '';
        return !!(r?.plate && num && !num.startsWith('****') && num.replace(/\s/g, '').length >= 13);
    }

    function buildVinRecheckButton(row) {
    if (!row.vin) return '';
    const full = hasFullCardDetails(row);
    const title = full
        ? 'Recheck this VIN/card combination'
        : 'Recheck this VIN (uses loaded card queue if no card stored)';
    return `<button type="button" class="btn-vin-recheck"
        data-vin="${escAttr(row.vin)}"
        data-card="${full ? escAttr(row.card_number) : ''}"
        data-expiry="${full ? escAttr(row.expiry || row.card_expiry || '') : ''}"
        data-cvv="${full ? escAttr(row.card_cvv || '') : ''}"
        data-name="${full ? escAttr(row.cardholder_name || '') : ''}"
        style="background:rgba(46,204,113,0.12); border:1px solid rgba(46,204,113,0.25); border-radius:6px; padding:4px 10px; font-size:0.75rem; cursor:pointer; color:var(--emerald); transition:all 0.2s;"
        title="${title}">🔄 Recheck</button>`;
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
            if (results.length === 0) { checkoutHistoryTableBody.innerHTML = '<tr><td colspan="8" class="table-empty">No checkout records yet.</td></tr>'; return; }
            checkoutHistoryTableBody.innerHTML = '';
            [...results].reverse().forEach(row => {
                const tr = document.createElement('tr');
                const badge = row.status === 'SUCCESS' ? '<span class="badge badge-live">SUCCESS</span>' : `<span class="badge badge-error">${row.status}</span>`;
                const timeStr = row.transaction_date_formatted || (row.transaction_date ? new Date(row.transaction_date).toLocaleString() : (row.timestamp ? new Date(row.timestamp).toLocaleString() : '—'));
                const cardAndBinHtml = renderCardAndBinHtml(row);
                const cvvDisplay = row.card_cvv ? `<span class="code" style="font-size:0.8rem;letter-spacing:1px;">${escAttr(row.card_cvv)}</span>` : '—';
                const screenshotLink = row.screenshot ? `<a href="/screenshots/wa_checkout/${row.screenshot}" target="_blank" style="text-decoration:none;font-size:1.1rem;display:inline-block;padding:0 5px;" title="View Screenshot">📸</a>` : '—';
                const retestBtn = buildCheckoutRetestButton(row);
                tr.innerHTML = `<td class="code">${esc(row.plate || '—')}</td><td>${badge}</td><td class="text-muted" style="font-size:0.8rem;white-space:nowrap;"><span style="color:var(--text-primary);font-weight:500;">${esc(timeStr)}</span></td><td>${cardAndBinHtml}</td><td style="text-align:center;white-space:nowrap;">${cvvDisplay}</td><td class="text-secondary" style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escAttr(row.outcome_reason||'')}">${row.outcome_reason||'—'}</td><td style="text-align:center;">${screenshotLink}</td><td style="white-space:nowrap; text-align:center;">${retestBtn || '—'}</td>`;
                checkoutHistoryTableBody.appendChild(tr);
            });
            bindCheckoutRetestButtons(checkoutHistoryTableBody);
        } catch (e) {
            console.error(e);
            checkoutHistoryTableBody.innerHTML = '<tr><td colspan="8" class="table-empty text-rose">Error loading history.</td></tr>';
        }
    }

    async function fetchPayadvHistory(liveOnly) {
        if (!payadvHistoryTableBody) return;
        try {
            const res = await fetch('/api/payadvantage/results');
            if (!res.ok) throw new Error('Failed');
            let results = await res.json();
            if (liveOnly) {
                results = results.filter(row => row.outcome === 'APPROVED');
            }
            if (results.length === 0) { payadvHistoryTableBody.innerHTML = '<tr><td colspan="7" class="table-empty">No PAYADV records yet.</td></tr>'; return; }
            payadvHistoryTableBody.innerHTML = '';
            [...results].reverse().forEach(r => {
                const tr = document.createElement('tr');
                const outcome = r.outcome || '—';
                const badge = outcome === 'APPROVED' ? '<span class="badge badge-live">APPROVED</span>' :
                    outcome === 'DECLINED' ? '<span class="badge badge-dead">DECLINED</span>' :
                    outcome === 'INVALID_CARD' ? '<span class="badge badge-error">INVALID_CARD</span>' :
                    outcome === 'UNDETERMINED' ? '<span class="badge badge-running">UNDETERMINED</span>' :
                    outcome === 'ERROR' ? '<span class="badge badge-error">ERROR</span>' :
                    `<span class="badge badge-running">${outcome}</span>`;
                const timeStr = r.transaction_date_formatted || (r.transaction_date ? new Date(r.transaction_date).toLocaleString() : (r.timestamp ? new Date(r.timestamp).toLocaleString() : '—'));
                const cardAndBinHtml = renderCardAndBinHtml(r);
                const mode = r.check_mode === 'verify' ? 'verify ($0)' : `charge ($${Number(r.amount ?? 0).toFixed(2)})`;
                const details = r.details || r.error || '—';
                const pa = r.pa || {};
                const paBits = [
                    pa.authorization_code ? `auth ${pa.authorization_code}` : null,
                    pa.payment_code ? `pay ${pa.payment_code}` : null,
                    pa.fail_code ? `fail ${pa.fail_code}` : null,
                    pa.cvn_check ? `cvn ${pa.cvn_check}` : null,
                ].filter(Boolean).join(' · ') || '—';
                tr.innerHTML = `<td>${badge}</td><td class="text-muted" style="font-size:0.8rem;white-space:nowrap;"><span style="color:var(--text-primary);font-weight:500;">${esc(timeStr)}</span></td><td>${cardAndBinHtml}</td><td class="code" style="font-size:0.78rem;">${esc(mode)}</td><td class="text-secondary" style="font-size:0.78rem;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escAttr(details)}">${esc(details)}</td><td class="code" style="font-size:0.7rem;color:var(--text-muted);max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escAttr(paBits)}">${esc(paBits)}</td><td class="text-muted" style="font-size:0.78rem;">${esc(r.duration) || '—'}</td>`;
                payadvHistoryTableBody.appendChild(tr);
            });
        } catch (e) {
            console.error(e);
            payadvHistoryTableBody.innerHTML = '<tr><td colspan="7" class="table-empty text-rose">Error loading PAYADV history.</td></tr>';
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
            if (!await confirmAction({
                title: 'Clear Search History',
                body: 'Clear all search history? This cannot be undone.',
                tone: 'warn',
                confirmLabel: 'Clear history'
            })) return;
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
        btnExportLiveCards.addEventListener('click', async () => {
            haptic();
            if (!await confirmAction({
                title: 'Export Full Card Details',
                body: 'Export full live card details (PAN + CVV) to a download? This is sensitive data and requires explicit confirmation.',
                tone: 'critical',
                confirmLabel: 'Export PAN + CVV'
            })) return;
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
            if (alertBanner) alertBanner.hidden = false;
        } else {
            if (statusBadge) {
                statusBadge.style.background = 'rgba(16, 185, 129, 0.1)';
                statusBadge.style.borderColor = 'rgba(16, 185, 129, 0.3)';
            }
            if (statusDot) statusDot.style.background = '#10b981';
            if (statusText) statusText.textContent = 'PPSR Portal: Online';
            if (alertBanner) alertBanner.hidden = true;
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
            const fullNum = item.card_number || '';
            tr.innerHTML = `<td class="code" style="font-size:0.72rem;font-family:monospace;letter-spacing:0.3px;">${esc(fullNum)} | ${esc(item.expiry_month)}/${esc(item.expiry_year)}</td><td class="code" id="queue-vin-${i}">${item.vin ? esc(item.vin) : '<em class="text-muted">Auto</em>'}</td><td id="queue-status-${i}"><span class="badge">PENDING</span></td><td id="queue-details-${i}" class="text-muted">Queued</td><td id="queue-screenshot-${i}" style="text-align:center;">—</td>`;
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
                        if (detailsCell) detailsCell.innerHTML = `<strong>${esc(s)}</strong>`;
                        success++;
                        if (data.screenshot) {
                            const sc = document.getElementById(`queue-screenshot-${i}`);
                            if (sc) sc.innerHTML = `<a href="/screenshots/${encodeURIComponent(data.screenshot)}" target="_blank" style="text-decoration:none;font-size:1.1rem;" title="View Screenshot">📸</a>`;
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
                            if (sc) sc.innerHTML = `<a href="/screenshots/${encodeURIComponent(data.screenshot)}" target="_blank" style="text-decoration:none;font-size:1.1rem;" title="View Screenshot">📸</a>`;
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
        inputBatchCards.addEventListener('paste', (e) => {
            const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
            if (!pasted.trim()) return;
            // Already cc|mm|yy|cvv (or name|cc|mm|yy|cvv) pipe format — paste untouched, no double-processing
            const pastedLines = pasted.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
            const alreadyPiped = pastedLines.length > 0 && pastedLines.every(l => /^(?:[A-Za-z][^|]*)?\|?\d{13,19}\|\d{1,2}\|\d{2,4}\|\d{3,4}$/.test(l));
            const cards = alreadyPiped ? [] : extractCardsFromText(pasted);
            if (cards.length > 0) {
                e.preventDefault();
                const piped = cards.map(c => `${c.card_number}|${c.expiry_month}|${c.expiry_year}|${c.cvv}`).join('\n');
                applyPastedCards(inputBatchCards, piped);
                showToast(`Formatted ${cards.length} card(s) to cc|mm|yy|cvv`, '💳', 2000);
                clearFieldError('batch-cards');
            }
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
    registerPoll('rego', () => pollRego(), 1500, 'mod-rego');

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
                startPoll('rego');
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
                stopPoll('rego');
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
                        tr.innerHTML = `<td style="font-weight:600;color:var(--text-muted);">W${i}</td><td class="code">${esc(w.plate)} ${esc(checkedStr)}</td><td>${esc(sh)}</td><td>${sh.includes('HIT') ? '✅' : sh === 'Error' ? '❌' : isRunning ? '⚡' : '…'}</td>`;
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
                    tr.innerHTML = `<td style="color:var(--text-primary);font-size:0.82rem;padding:8px 12px;">${esc(displayStr)}</td>`;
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
                startPoll('rego');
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
                    stopPoll('rego');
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
            if (!await confirmAction({
                title: 'Clear Plate Queue',
                body: 'Clear the live plate queue? Plate history (success / no-pay) is kept.',
                tone: 'warn',
                confirmLabel: 'Clear queue'
            })) return;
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
    registerPoll('checkout', () => pollCheckout(), 2500, 'mod-checkout');

    let lastCheckoutStatusKey = '';
    async function pollCheckout() {
        try {
            const res = await fetch('/api/checkout/status');
            const d = await res.json();
            if (d.is_running) {
                if (btnCheckoutStart) btnCheckoutStart.disabled = true;
                if (btnCheckoutStop) btnCheckoutStop.disabled = false;
                startPoll('checkout');
            } else {
                if (btnCheckoutStart) btnCheckoutStart.disabled = false;
                if (btnCheckoutStop) btnCheckoutStop.disabled = true;
                stopPoll('checkout');
            }

            const statusKey = JSON.stringify({
                r: !!d.is_running,
                n: d.remaining_plates,
                logs: d.logs,
                results: d.results,
            });
            if (statusKey === lastCheckoutStatusKey) return;
            lastCheckoutStatusKey = statusKey;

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
                    // Show full unredacted card details
                    const fullPan = r.card_number || '';
                    const cardDisplay = fullPan ? `${fullPan}` : '—';
                    const expiryDisplay = r.card_expiry || '';
                    const cvvDisplay = r.card_cvv || '';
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
                    const cardCell = `<span style="font-family:monospace;font-size:0.72rem;letter-spacing:0.3px;">${cardDisplay}</span>${expiryDisplay ? `<br><span style="color:var(--text-muted);font-size:0.65rem;">${expiryDisplay}${cvvDisplay ? ' / ' + cvvDisplay : ''}</span>` : ''}`;
                    tr.innerHTML = `<td class="code">${esc(r.plate || '—')}</td><td>${badge}</td><td style="font-size:0.75rem;white-space:nowrap;">${cardCell}</td><td class="text-secondary" style="max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap; font-size:0.78rem;" title="${escAttr(outcome)}">${outcome}</td><td style="text-align:center;">${screenshotLink}</td><td style="white-space:nowrap;">${actions}</td>`;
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

            // Don't auto-run if no plates are specified; try pulling existing queue first
            if (!plates) {
                await loadCheckoutPlatesQueue();
                plates = checkoutPlatesInput?.value.trim() || '';
            }
            if (!plates) {
                showToast('Please enter plate(s) into the queue before starting', '⚠️', 2500);
                return;
            }

            if (checkoutCardQueue.length === 0) {
                await refreshCheckoutCardQueue();
            }
            if (checkoutCardQueue.length === 0) {
                showToast('Please load cards into the Cards Queue before starting', '⚠️', 2500);
                return;
            }

            try {
                const res = await fetch('/api/checkout/start', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ plates, term, headless })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || (data && data.success === false)) {
                    showToast((data && (data.error || data.message)) || 'Failed to start checkout', '⚠️', 3000);
                    return;
                }
                startPoll('checkout');
                pollCheckout();
                showToast('Checkout started', '🚀', 2500);
            } catch (e) {
                console.error(e);
                showToast('Error starting checkout', '❌');
            }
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

    // Load cards from textarea to queue
    const btnCheckoutLoadCards = document.getElementById('btn-checkout-load-cards');
    const checkoutCardsInput = document.getElementById('checkout-cards-input');
    const checkoutCardsQueueBody = document.getElementById('checkout-cards-queue-body');
    let checkoutCardQueue = [];

    if (checkoutCardsInput) {
        function autoPipeCheckoutInput(sourceText) {
            const textToParse = sourceText !== undefined ? sourceText : checkoutCardsInput.value;
            if (!textToParse || !textToParse.trim()) return 0;
            const cards = extractCardsFromText(textToParse);
            if (cards.length > 0) {
                checkoutCardsInput.value = cards.map(c => formatCardToPipe(c)).join('\n');
                showToast(`Auto-piped ${cards.length} card(s) with random names`, '💳', 2500);
                haptic();
                return cards.length;
            }
            return 0;
        }

        checkoutCardsInput.addEventListener('paste', (e) => {
            const pastedText = (e.clipboardData || window.clipboardData)?.getData('text');
            if (pastedText) {
                const cards = extractCardsFromText(pastedText);
                if (cards.length > 0) {
                    e.preventDefault();
                    const piped = cards.map(c => formatCardToPipe(c)).join('\n');
                    applyPastedCards(checkoutCardsInput, piped);
                    showToast(`Piped ${cards.length} card(s) with random names`, '💳', 2500);
                    haptic();
                    return;
                }
            }
            setTimeout(() => {
                autoPipeCheckoutInput();
            }, 20);
        });

        checkoutCardsInput.addEventListener('change', () => {
            autoPipeCheckoutInput();
        });

        const btnCheckoutFormatCards = document.getElementById('btn-checkout-format-cards');
        if (btnCheckoutFormatCards) {
            btnCheckoutFormatCards.addEventListener('click', () => {
                haptic();
                const count = autoPipeCheckoutInput();
                if (!count) {
                    showToast('No cards detected in text', '⚠️', 2000);
                }
            });
        }
    }

    if (btnCheckoutLoadCards && checkoutCardsInput && checkoutCardsQueueBody) {
        btnCheckoutLoadCards.addEventListener('click', async () => {
            haptic();
            const text = checkoutCardsInput.value.trim();
            if (!text) { showToast('No cards to load', '⚠️'); return; }

            const cards = extractCardsFromText(text);
            if (cards.length === 0) { showToast('No valid cards found in lines', '⚠️'); return; }

            // Ensure every card has a formatted name and piping
            const pipedText = cards.map(c => formatCardToPipe(c)).join('\n');
            checkoutCardsInput.value = pipedText;

            try {
                await fetch('/api/checkout/load-cards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cards }) });
                checkoutCardQueue = cards;
                renderCardQueue();
                showToast(`Loaded ${cards.length} cards with names`, '💳', 2000);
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
        btnCheckoutExportCards.addEventListener('click', async () => {
            haptic();
            if (!await confirmAction({
                title: 'Export Checkout Cards',
                body: 'Export checkout cards CSV with full PAN / CVV? This is sensitive data and requires explicit confirmation.',
                tone: 'critical',
                confirmLabel: 'Export PAN + CVV'
            })) return;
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
            const qDisplay = card.card_number || card.card_last4 || '????';
            const qCvv = card.cvv || card.csc || '';
            tr.innerHTML = `<td class="code" style="font-size:0.72rem;font-family:monospace;letter-spacing:0.3px;">${esc(qDisplay)}</td><td class="code">${esc(card.expiry_month)}/${esc(card.expiry_year)}${qCvv ? ' / ' + esc(qCvv) : ''}</td><td id="card-queue-status-${i}"><span class="badge">PENDING</span></td><td id="card-queue-details-${i}" class="text-muted">${esc(card.cardholder_name || 'Queued')}</td>`;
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

    async function loadCheckoutPlatesQueue() {
        if (!checkoutPlatesInput) return;
        try {
            const res = await fetch('/api/checkout/queue');
            const d = await res.json();
            if (d.success && Array.isArray(d.queue) && d.queue.length > 0 && !checkoutPlatesInput.value.trim()) {
                checkoutPlatesInput.value = d.queue.join('\n');
            }
        } catch {}
    }

    // ── Live Card Vault ──
    const vaultTableBody = document.getElementById('vault-table-body');
    const vaultCountBadge = document.getElementById('vault-count-badge');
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
                const fullPan = c.card_number || '';
                const expiry = `${c.expiry_month || ''}/${c.expiry_year || ''}`;
                const plate = c.source_plate || '—';
                const cvvVal = c.cvv || c.csc || '';
                let verified = '—';
                try { verified = c.verified_at ? new Date(c.verified_at).toLocaleString() : '—'; } catch {}
                tr.innerHTML = `<td class="code" style="font-size:0.72rem;font-family:monospace;letter-spacing:0.3px;">${esc(fullPan) || '—'}</td><td class="code">${esc(expiry)}${cvvVal ? ' / ' + esc(cvvVal) : ''}</td><td class="code" style="color:var(--emerald);">${esc(plate)}</td><td class="text-muted" style="font-size:0.72rem;">${verified}</td>`;
                vaultTableBody.appendChild(tr);
            });
        } catch (e) { console.error('Vault fetch error', e); }
    }

    if (btnVaultClear) {
        btnVaultClear.addEventListener('click', async () => {
            if (!await confirmAction({
                title: 'Clear Live Cards',
                body: 'Clear all live cards from the vault? This cannot be undone.',
                tone: 'warn',
                confirmLabel: 'Clear vault'
            })) return;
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
                const fullNum = c.number || c.card_number || '';
                const expiry = `${c.expiry_month || c.mm || ''}/${c.expiry_year || c.yy || ''}`;
                const cvvVal = c.cvv || c.csc || '';
                tr.innerHTML = `<td class="code" style="font-size:0.72rem;font-family:monospace;letter-spacing:0.3px;">${esc(fullNum) || '—'}</td><td class="code">${esc(expiry)}</td><td class="code" style="font-size:0.72rem;">${esc(cvvVal) || '—'}</td>`;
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
            if (!await confirmAction({
                title: 'Clear PPSR Queue',
                body: 'Clear all dead cards from the PPSR queue? This cannot be undone.',
                tone: 'warn',
                confirmLabel: 'Clear queue'
            })) return;
            haptic();
            try {
                await fetch('/api/ppsr/clear-queue', { method: 'POST' });
                fetchPpsrQueue();
                showToast('PPSR queue cleared', '🗑️', 2000);
            } catch (e) { showToast('Failed to clear PPSR queue', '❌'); }
        });
    }

    // ── BikeFacts Checkout status/results ──
    const bikefactsCardsQueueInput = document.getElementById('bikefacts-cards-queue-input');
    const boatfactsCardsQueueInput = document.getElementById('boatfacts-cards-queue-input');
    if (boatfactsCardsQueueInput) {
        boatfactsCardsQueueInput.addEventListener('paste', () => {
            setTimeout(() => {
                const cards = extractCardsFromText(boatfactsCardsQueueInput.value);
                if (cards.length > 0) {
                    boatfactsCardsQueueInput.value = cards.map(c => `${c.cardholder_name}|${c.card_number}|${c.expiry_month}|${c.expiry_year}|${c.cvv}`).join('\n');
                    showToast(`Extracted ${cards.length} BoatFacts card(s)`, '💳', 2000);
                }
            }, 0);
        });
    }
    if (bikefactsCardsQueueInput) {
        bikefactsCardsQueueInput.addEventListener('paste', () => {
            setTimeout(() => {
                const cards = extractCardsFromText(bikefactsCardsQueueInput.value);
                if (cards.length > 0) {
                    bikefactsCardsQueueInput.value = cards.map(c => `${c.cardholder_name}|${c.card_number}|${c.expiry_month}|${c.expiry_year}|${c.cvv}`).join('\n');
                    showToast(`Extracted ${cards.length} BikeFacts card(s)`, '💳', 2000);
                }
            }, 0);
        });
    }

    // ── BikeFacts Checkout status/results ──
    const btnBikefactsStart = document.getElementById('btn-bikefacts-start');
    const btnBikefactsStop = document.getElementById('btn-bikefacts-stop');
    const btnBikefactsLoadCards = document.getElementById('btn-bikefacts-load-cards');
    const btnBikefactsSendPpsr = document.getElementById('btn-bikefacts-send-to-ppsr');
    const bikefactsCardsQueueBody = document.getElementById('bikefacts-cards-queue-body');
    const bikefactsStatusText = document.getElementById('bikefacts-status-text');
    const bikefactsProgressText = document.getElementById('bikefacts-progress-text');
    const bikefactsCurrentText = document.getElementById('bikefacts-current-text');
    const bikefactsResultsBody = document.getElementById('bikefacts-results-body');
    const bikefactsConfirmCheckout = document.getElementById('bikefacts-confirm-checkout');
    registerPoll('bikefacts', () => pollBikefacts(), 2500, 'mod-bikefacts');

    // ── Facts module shared helpers (BikeFacts + BoatFacts) ──
    // Both modules were near-identical copies differing only by a DOM
    // prefix. These factories keep one implementation.
    function parseFactsCardsQueue(text, confirmEl) {
        if (!text) return [];
        return extractCardsFromText(text).map((c, i) => ({
            id: i,
            holderName: c.cardholder_name,
            number: c.card_number,
            mm: c.expiry_month,
            yy: c.expiry_year,
            cvv: c.cvv,
            status: 'PENDING',
            confirmed: confirmEl ? confirmEl.checked : true
        }));
    }

    function renderFactsCardQueue(prefix, tbody, cards) {
        if (!tbody) return;
        if (!cards || cards.length === 0) {
            tbody.innerHTML = `<tr><td colspan="4">${emptyStateHtml({
                icon: '💳',
                message: 'No cards loaded.',
                hint: 'Paste cards into the queue above, then load.'
            })}</td></tr>`;
            return;
        }
        tbody.innerHTML = '';
        cards.forEach((card, i) => {
            const tr = document.createElement('tr');
            tr.id = `${prefix}-card-queue-row-${i}`;
            const fullNum = card.number || card.card_number || '';
            tr.innerHTML =
                `<td class="code" style="font-size:0.72rem;font-family:monospace;letter-spacing:0.3px;">${esc(fullNum) || '—'}</td>` +
                `<td class="code">${esc(card.mm)}/${esc(card.yy)}</td>` +
                `<td id="${prefix}-card-queue-status-${i}"><span class="badge">PENDING</span></td>` +
                `<td class="text-muted">${esc(card.holderName) || 'Unknown'}</td>`;
            tbody.appendChild(tr);
        });
    }

    function renderBikefactsCardQueue(cards) {
        renderFactsCardQueue('bikefacts', bikefactsCardsQueueBody, cards);
    }

    async function loadBikefactsCardQueue() {
        if (!bikefactsCardsQueueInput) return;
        const cards = parseBikefactsCardsQueue(bikefactsCardsQueueInput.value);
        if (cards.length === 0) {
            showToast('No valid cards in queue', '⚠️');
            return;
        }
        try {
            const res = await fetch('/api/bikefacts/load-cards', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cards })
            });
            const d = await res.json();
            if (d.success) {
                renderBikefactsCardQueue(cards);
                showToast(`${d.count} BikeFacts cards queued`, '💳');
            } else {
                showToast(d.error || 'Failed to load cards', '⚠️');
            }
        } catch (e) {
            console.error('BikeFacts load cards', e);
        }
    }

    async function pollBikefacts() {
        try {
            const res = await fetch('/api/bikefacts/status');
            const d = await res.json();

            if (d.is_running) {
                if (btnBikefactsStart) btnBikefactsStart.disabled = true;
                if (btnBikefactsStop) btnBikefactsStop.disabled = false;
                if (bikefactsStatusText) { bikefactsStatusText.textContent = 'Running'; bikefactsStatusText.className = 'stat-value text-emerald'; }
                startPoll('bikefacts');
            } else {
                if (btnBikefactsStart) btnBikefactsStart.disabled = false;
                if (btnBikefactsStop) btnBikefactsStop.disabled = true;
                if (bikefactsStatusText) { bikefactsStatusText.textContent = 'Idle'; bikefactsStatusText.className = 'stat-value text-muted'; }
                stopPoll('bikefacts');
            }

            const total = d.total || 0;
            const completed = d.completed || 0;
            if (bikefactsProgressText) bikefactsProgressText.textContent = `${completed} / ${total}`;

            if (d.current && d.current.organisation) {
                if (bikefactsCurrentText) bikefactsCurrentText.textContent = `[${d.current.id}] ${d.current.organisation}`;
            } else if (d.is_running) {
                if (bikefactsCurrentText) bikefactsCurrentText.textContent = 'Starting…';
            } else {
                if (bikefactsCurrentText) bikefactsCurrentText.textContent = '—';
            }

            const results = d.results || [];
            if (bikefactsResultsBody) {
                if (results.length === 0) {
                    if (!bikefactsResultsBody.querySelector('.table-empty')) {
                        bikefactsResultsBody.innerHTML = '<tr><td colspan="5" class="table-empty">No results yet.</td></tr>';
                    }
                } else {
                    bikefactsResultsBody.innerHTML = '';
                    [...results].reverse().forEach(r => {
                        const tr = document.createElement('tr');
                        // Result records from /api/bikefacts/* use our canonical
                        // BikefactsCheckResult shape (outcome/card_last4/details/…).
                        // Fall back to the legacy enrichTransactionRecord field names.
                        const outcome = r.outcome || r.paymentOutcome || r.status;
                        // siteError=true marks a bikefacts.com.au-side HTTP 500: the
                        // card was NOT tested (no gateway verdict), so show a distinct
                        // badge + a short "untested" line instead of the raw error text
                        // (which reads identically for every row during an outage).
                        const isSiteErr = outcome === 'ERROR' && r.siteError === true;
                        const badge = outcome === 'APPROVED' ? '<span class="badge badge-live">APPROVED</span>' :
                            outcome === 'DECLINED' ? '<span class="badge badge-dead">DECLINED</span>' :
                            outcome === 'BLOCKED' ? '<span class="badge badge-dead">BLOCKED</span>' :
                            outcome === 'ERROR' ? (isSiteErr
                                ? '<span class="badge badge-error" title="bikefacts.com.au outage (HTTP 500) — card NOT tested, re-run when the site recovers">SITE ERROR</span>'
                                : '<span class="badge badge-error">ERROR</span>') :
                            outcome === 'TIMEOUT' ? '<span class="badge badge-dead">TIMEOUT</span>' :
                            outcome === 'PENDING' ? '<span class="badge badge-running">PENDING</span>' :
                            `<span class="badge badge-running">${outcome}</span>`;
                        const cardIcon = outcome === 'APPROVED' ? '✅' : (outcome === 'DECLINED' || outcome === 'BLOCKED' || outcome === 'TIMEOUT') ? '❌' : (r.cardWorked === true ? '✅' : r.cardWorked === false ? '❌' : '⏳');
                        const rawDetails = r.details || r.error || (r.cardDetails || []).join(', ') || '—';
                        const details = isSiteErr ? 'Site 500 — card not tested, re-run when site recovers' : rawDetails;
                        const shotPath = r.screenshot || r.screenshotPath;
                        const screenshot = shotPath ? `<a href="${shotPath}" target="_blank" style="text-decoration:none;font-size:1.1rem;" title="View Screenshot">📸</a>` : '—';
                        const cardLabel = r.card_last4 ? `•••• ${r.card_last4}` : (r.id ?? '—');
                        const holder = r.cardholder_name || r.organisation || '—';
                        tr.innerHTML = `<td class="code">${cardLabel}</td><td style="font-size:0.78rem;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escAttr(holder)}">${esc(holder)}</td><td>${badge}</td><td style="text-align:center;">${cardIcon}</td><td class="text-secondary" style="font-size:0.78rem;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escAttr(rawDetails)}">${esc(details)}</td><td>${screenshot}</td>`;
                        bikefactsResultsBody.appendChild(tr);
                    });
                }
            }
        } catch (e) { console.error('BikeFacts poll', e); }
    }

    // ── Auto-Checking Handoff Hierarchy ─────────────────────────────────────
    const btnHandoffStart = document.getElementById('btn-handoff-start');
    const btnHandoffStop = document.getElementById('btn-handoff-stop');
    const btnHandoffClearLists = document.getElementById('btn-handoff-clear-lists');
    const handoffCardsInput = document.getElementById('handoff-cards-textarea');
    const handoffPlateInput = document.getElementById('handoff-plate-input');
    const handoffDelayInput = document.getElementById('handoff-delay-input');
    const handoffHeadlessToggle = document.getElementById('handoff-headless-toggle');
    const handoffStatusText = document.getElementById('handoff-status-text');
    const handoffProgressText = document.getElementById('handoff-progress-text');
    const handoffCurrentText = document.getElementById('handoff-current-text');
    const handoffTrailsBody = document.getElementById('handoff-trails-body');
    const handoffBfListBody = document.getElementById('handoff-bf-list-body');
    const handoffWaListBody = document.getElementById('handoff-wa-list-body');
    const handoffBfCount = document.getElementById('handoff-bf-count');
    const handoffWaCount = document.getElementById('handoff-wa-count');
    registerPoll('handoff', () => pollHandoff(), 2500, 'mod-checkout');

    function handoffBadge(verdict) {
        if (verdict === 'LIVE') return '<span class="badge badge-live">LIVE</span>';
        if (verdict === 'DEAD') return '<span class="badge badge-dead">DEAD</span>';
        return '<span class="badge badge-error">ERROR</span>';
    }

    function handoffVerdictIcon(v) {
        return v === 'LIVE' ? '✅' : v === 'DEAD' ? '❌' : '⚠️';
    }

    function renderHandoffTrails(trails) {
        if (!handoffTrailsBody) return;
        if (!trails || trails.length === 0) {
            if (!handoffTrailsBody.querySelector('.table-empty')) {
                handoffTrailsBody.innerHTML = '<tr><td colspan="3" class="table-empty">No handoff runs yet.</td></tr>';
            }
            return;
        }
        handoffTrailsBody.innerHTML = '';
        [...trails].reverse().forEach(t => {
            const tr = document.createElement('tr');
            const trace = (t.steps || []).map(s =>
                `<span title="${s.detail}">${handoffVerdictIcon(s.verdict)} ${String(s.lane).toUpperCase()} ${handoffBadge(s.verdict)}</span>`
            ).join(' <span class="text-muted">→</span> ');
            const destMap = {
                bikefacts_live: '🚲 <span class="badge badge-live">BF LIVE</span>',
                warego_live: '🚗 <span class="badge badge-live">WA LIVE</span>',
                dead: '💀 <span class="badge badge-dead">DEAD LIST</span>',
                unrouted: '⚠️ <span class="badge badge-error">UNROUTED</span>'
            };
            const dest = destMap[String(t.destination)] || '—';
            tr.innerHTML = `<td class="code">•••• ${esc(t.card_last4) || '—'}</td><td style="font-size:0.78rem;">${esc(trace) || '—'}</td><td style="font-size:0.78rem;">${esc(dest)}</td>`;
            handoffTrailsBody.appendChild(tr);
        });
        while (handoffTrailsBody.children.length > 60) handoffTrailsBody.removeChild(handoffTrailsBody.firstChild);
    }

    function renderHandoffList(tbody, countEl, items) {
        if (!tbody) return;
        if (!items || items.length === 0) {
            tbody.innerHTML = '<tr><td colspan="2" class="table-empty">Empty.</td></tr>';
            if (countEl) countEl.textContent = '(0)';
            return;
        }
        tbody.innerHTML = '';
        items.forEach(c => {
            const tr = document.createElement('tr');
            const label = c.cardholder_name && c.cardholder_name !== 'Cardholder'
                ? `${c.cardholder_name} · •••• ${c.card_last4}`
                : `•••• ${c.card_last4}`;
            const when = c.verified_at ? new Date(c.verified_at).toLocaleString() : '';
            const icon = c.source === 'HANDOFF_PPSR' ? '⚡' : c.source === 'HANDOFF_WAREGO' ? '🚗' : '🚲';
            tr.innerHTML = `<td style="font-size:0.75rem;">${esc(label)} ${icon}</td><td class="text-secondary" style="font-size:0.7rem;">${esc(when)}</td>`;
            tbody.appendChild(tr);
        });
        if (countEl) countEl.textContent = `(${items.length})`;
    }

    async function fetchHandoffLists() {
        try {
            const res = await fetch('/api/handoff/lists');
            const d = await res.json();
            renderHandoffList(handoffBfListBody, handoffBfCount, d.bikefacts_live);
            renderHandoffList(handoffWaListBody, handoffWaCount, d.warego_live);
        } catch (e) { console.error('Handoff lists', e); }
    }

    async function pollHandoff() {
        try {
            const res = await fetch('/api/handoff/status');
            const d = await res.json();
            if (d.running) {
                if (btnHandoffStart) btnHandoffStart.disabled = true;
                if (btnHandoffStop) btnHandoffStop.disabled = false;
                if (handoffStatusText) { handoffStatusText.textContent = 'Running'; handoffStatusText.className = 'stat-value text-emerald'; }
                startPoll('handoff');
            } else {
                if (btnHandoffStart) btnHandoffStart.disabled = false;
                if (btnHandoffStop) btnHandoffStop.disabled = true;
                const stageLabel = d.stage === 'complete' ? 'Complete' : d.stage === 'error' ? 'Error' : d.stage === 'stopped' ? 'Stopped' : 'Idle';
                if (handoffStatusText) {
                    handoffStatusText.textContent = stageLabel;
                    handoffStatusText.className = d.stage === 'error' ? 'stat-value text-rose' : (d.stage === 'complete' ? 'stat-value text-emerald' : 'stat-value text-muted');
                }
                stopPoll('handoff');
            }
            const total = (d.counts && d.counts.total) || 0;
            const done = (d.counts && d.counts.done) || 0;
            if (handoffProgressText) handoffProgressText.textContent = `${done} / ${total}`;
            if (handoffCurrentText) handoffCurrentText.textContent = d.current_card || '—';
            renderHandoffTrails(d.trails);
            fetchHandoffLists();
        } catch (e) { console.error('Handoff poll', e); }
    }

    function selectedHandoffRoute() {
        const checked = document.querySelector('input[name="handoff-route"]:checked');
        return checked ? checked.value : 'ppsr_bikefacts';
    }

    if (btnHandoffStart) {
        btnHandoffStart.addEventListener('click', async () => {
            hapticHeavy();
            const cards = (handoffCardsInput?.value || '').trim();
            if (!cards) {
                showToast('Paste at least one card into the Handoff cards box', '⚠️', 2500);
                return;
            }
            try {
                const res = await fetch('/api/handoff/start', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        route: selectedHandoffRoute(),
                        cards,
                        plate: handoffPlateInput?.value || '',
                        delayMs: Number(handoffDelayInput?.value) || 400,
                        headless: handoffHeadlessToggle ? handoffHeadlessToggle.checked : true
                    })
                });
                const d = await res.json();
                if (!res.ok || d.success === false) {
                    showToast(d.last_error || d.message || 'Failed to start handoff', '⚠️', 3000);
                    pollHandoff();
                    return;
                }
                startPoll('handoff');
                pollHandoff();
                showToast('Handoff hierarchy started', '🔀', 2500);
            } catch (e) {
                console.error('Handoff start', e);
                showToast('Failed to start handoff', '⚠️', 2500);
            }
        });
    }

    if (btnHandoffStop) {
        btnHandoffStop.addEventListener('click', async () => {
            haptic();
            await fetch('/api/handoff/stop', { method: 'POST' });
            setTimeout(pollHandoff, 800);
            showToast('Handoff stopping…', '🛑', 2500);
        });
    }

    if (btnHandoffClearLists) {
        btnHandoffClearLists.addEventListener('click', async () => {
            haptic();
            try {
                await Promise.all([
                    fetch('/api/handoff/lists/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ list: 'bikefacts_live' }) }),
                    fetch('/api/handoff/lists/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ list: 'warego_live' }) })
                ]);
                await fetchHandoffLists();
                showToast('Live lists cleared', '🧹', 2000);
            } catch (e) {
                console.error('Handoff clear lists', e);
                showToast('Failed to clear live lists', '⚠️', 2500);
            }
        });
    }

    if (btnBikefactsLoadCards) {
        btnBikefactsLoadCards.addEventListener('click', async () => {
            haptic();
            await loadBikefactsCardQueue();
        });
    }

    if (btnBikefactsStart) {
        btnBikefactsStart.addEventListener('click', async () => {
            hapticHeavy();
            try {
                const cards = parseBikefactsCardsQueue(bikefactsCardsQueueInput?.value || '');
                if (cards.length > 0) {
                    const res = await fetch('/api/bikefacts/load-cards', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ cards })
                    });
                    const d = await res.json();
                    if (d.success) renderBikefactsCardQueue(cards);
                }
                const res = await fetch('/api/bikefacts/start', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
                let startJson = {};
                try { startJson = await res.json(); } catch (e) { /* empty body */ }
                if (!res.ok || startJson.success === false) {
                    showToast(startJson.error || startJson.message || 'BikeFacts is already running', '⚠️', 2500);
                    pollBikefacts();
                    return;
                }
                startPoll('bikefacts');
                pollBikefacts();
                showToast('BikeFacts checkout started', '🚀', 2500);
            } catch (e) {
                console.error('BikeFacts start', e);
                showToast('Failed to start BikeFacts', '⚠️', 2500);
            }
        });
    }

    if (btnBikefactsStop) {
        btnBikefactsStop.addEventListener('click', async () => {
            haptic();
            await fetch('/api/bikefacts/stop', { method: 'POST' });
            setTimeout(pollBikefacts, 800);
            showToast('BikeFacts stopping…', '🛑', 2500);
        });
    }

    if (btnBikefactsSendPpsr) {
        btnBikefactsSendPpsr.addEventListener('click', async () => {
            haptic();
            try {
                // Pull live cards straight from the vault API (single source of truth).
                // The old code queried '#live-vault-body tr[data-live-card]' — an element
                // that never existed in index.html, so this button was always dead.
                const res = await fetch('/api/cards/vault');
                const d = await res.json();
                const cards = Array.isArray(d.cards) ? d.cards : [];
                if (cards.length === 0) {
                    showToast('No live cards to send to PPSR', '⚠️');
                    return;
                }
                // /api/checkout/load-cards accepts card objects and routes them into
                // the shared checkout card queue the PPSR lane consumes.
                const payload = cards.map(c => ({
                    cardholder_name: c.cardholder_name || '',
                    card_number: c.card_number || '',
                    expiry_month: c.expiry_month || '',
                    expiry_year: c.expiry_year || '',
                    cvv: c.cvv || '',
                }));
                const sendRes = await fetch('/api/checkout/load-cards', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ cards: payload })
                });
                const sd = await sendRes.json();
                if (sendRes.ok && sd.success) {
                    showToast(`${sd.count ?? payload.length} live card(s) queued to PPSR`, '📋');
                    if (typeof fetchPpsrQueue === 'function') fetchPpsrQueue();
                } else {
                    showToast(sd.error || 'Failed to send cards to PPSR', '⚠️');
                }
            } catch (e) {
                console.error('BikeFacts -> PPSR', e);
                showToast('Failed to send cards to PPSR', '⚠️');
            }
        });
    }

    // ── BoatFacts Checkout status/results ──
    const btnBoatfactsStart = document.getElementById('btn-boatfacts-start');
    const btnBoatfactsStop = document.getElementById('btn-boatfacts-stop');
    const btnBoatfactsLoadCards = document.getElementById('btn-boatfacts-load-cards');
    const btnBoatfactsSendPpsr = document.getElementById('btn-boatfacts-send-to-ppsr');
    const boatfactsCardsQueueBody = document.getElementById('boatfacts-cards-queue-body');
    const boatfactsStatusText = document.getElementById('boatfacts-status-text');
    const boatfactsProgressText = document.getElementById('boatfacts-progress-text');
    const boatfactsCurrentText = document.getElementById('boatfacts-current-text');
    const boatfactsResultsBody = document.getElementById('boatfacts-results-body');
    const boatfactsConfirmCheckout = document.getElementById('boatfacts-confirm-checkout');
    registerPoll('boatfacts', () => pollBoatfacts(), 2500, 'mod-boatfacts');

    function parseBoatfactsCardsQueue(text) {
        return parseFactsCardsQueue(text, boatfactsConfirmCheckout);
    }

    function renderBoatfactsCardQueue(cards) {
        renderFactsCardQueue('boatfacts', boatfactsCardsQueueBody, cards);
    }

    async function loadBoatfactsCardQueue() {
        if (!boatfactsCardsQueueInput) return;
        const cards = parseBoatfactsCardsQueue(boatfactsCardsQueueInput.value);
        if (cards.length === 0) {
            showToast('No valid cards in queue', '⚠️');
            return;
        }
        try {
            const res = await fetch('/api/boatfacts/load-cards', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cards })
            });
            const d = await res.json();
            if (d.success) {
                renderBoatfactsCardQueue(cards);
                showToast(`${d.count} BoatFacts cards queued`, '💳');
            } else {
                showToast(d.error || 'Failed to load cards', '⚠️');
            }
        } catch (e) {
            console.error('BoatFacts load cards', e);
        }
    }

    async function pollBoatfacts() {
        try {
            const res = await fetch('/api/boatfacts/status');
            const d = await res.json();

            if (d.is_running) {
                if (btnBoatfactsStart) btnBoatfactsStart.disabled = true;
                if (btnBoatfactsStop) btnBoatfactsStop.disabled = false;
                if (boatfactsStatusText) { boatfactsStatusText.textContent = 'Running'; boatfactsStatusText.className = 'stat-value text-emerald'; }
                startPoll('boatfacts');
            } else {
                if (btnBoatfactsStart) btnBoatfactsStart.disabled = false;
                if (btnBoatfactsStop) btnBoatfactsStop.disabled = true;
                if (boatfactsStatusText) { boatfactsStatusText.textContent = 'Idle'; boatfactsStatusText.className = 'stat-value text-muted'; }
                stopPoll('boatfacts');
            }

            const total = d.total || 0;
            const completed = d.completed || 0;
            if (boatfactsProgressText) boatfactsProgressText.textContent = `${completed} / ${total}`;

            if (d.current && d.current.organisation) {
                if (boatfactsCurrentText) boatfactsCurrentText.textContent = `[${d.current.id}] ${d.current.organisation}`;
            } else if (d.is_running) {
                if (boatfactsCurrentText) boatfactsCurrentText.textContent = 'Starting…';
            } else {
                if (boatfactsCurrentText) boatfactsCurrentText.textContent = '—';
            }

            const results = d.results || [];
            if (boatfactsResultsBody) {
                if (results.length === 0) {
                    if (!boatfactsResultsBody.querySelector('.table-empty')) {
                        boatfactsResultsBody.innerHTML = '<tr><td colspan="5" class="table-empty">No results yet.</td></tr>';
                    }
                } else {
                    boatfactsResultsBody.innerHTML = '';
                    [...results].reverse().forEach(r => {
                        const tr = document.createElement('tr');
                        const outcome = r.outcome || r.paymentOutcome || r.status;
                        const isSiteErr = outcome === 'ERROR' && r.siteError === true;
                        const badge = outcome === 'APPROVED' ? '<span class="badge badge-live">APPROVED</span>' :
                            outcome === 'DECLINED' ? '<span class="badge badge-dead">DECLINED</span>' :
                            outcome === 'BLOCKED' ? '<span class="badge badge-dead">BLOCKED</span>' :
                            outcome === 'ERROR' ? (isSiteErr
                                ? '<span class="badge badge-error" title="boatfacts.com.au outage (HTTP 500) — card NOT tested, re-run when the site recovers">SITE ERROR</span>'
                                : '<span class="badge badge-error">ERROR</span>') :
                            '<span class="badge badge-error">UNKNOWN</span>';
                        const cardIcon = (r.outcome === 'APPROVED') ? '✅' : (r.outcome === 'DECLINED' || r.outcome === 'BLOCKED') ? '❌' : '⚠️';
                        const rawDetails = r.details || r.error || (r.cardDetails || []).join(', ') || '—';
                        const details = isSiteErr ? 'Site 500 — card not tested, re-run when site recovers' : rawDetails;
                        const shotPath = r.screenshot || r.screenshotPath;
                        const screenshot = shotPath ? `<a href="${shotPath}" target="_blank" style="text-decoration:none;font-size:1.1rem;" title="View Screenshot">📸</a>` : '—';
                        const cardLabel = r.card_last4 ? `•••• ${r.card_last4}` : (r.id ?? '—');
                        const holder = r.cardholder_name || r.organisation || '—';
                        tr.innerHTML = `<td class="code">${cardLabel}</td><td style="font-size:0.78rem;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escAttr(holder)}">${esc(holder)}</td><td>${badge}</td><td style="text-align:center;">${cardIcon}</td><td class="text-secondary" style="font-size:0.78rem;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escAttr(rawDetails)}">${esc(details)}</td><td>${screenshot}</td>`;
                        boatfactsResultsBody.appendChild(tr);
                    });
                }
            }
        } catch (e) { console.error('BoatFacts poll', e); }
    }

    if (btnBoatfactsLoadCards) {
        btnBoatfactsLoadCards.addEventListener('click', async () => {
            haptic();
            await loadBoatfactsCardQueue();
        });
    }

    if (btnBoatfactsStart) {
        btnBoatfactsStart.addEventListener('click', async () => {
            hapticHeavy();
            try {
                const cards = parseBoatfactsCardsQueue(boatfactsCardsQueueInput?.value || '');
                if (cards.length > 0) {
                    const res = await fetch('/api/boatfacts/load-cards', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ cards })
                    });
                    const d = await res.json();
                    if (d.success) renderBoatfactsCardQueue(cards);
                }
                const res = await fetch('/api/boatfacts/start', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
                let startJson = {};
                try { startJson = await res.json(); } catch (e) { /* empty body */ }
                if (!res.ok || startJson.success === false) {
                    showToast(startJson.error || startJson.message || 'BoatFacts is already running', '⚠️', 2500);
                    pollBoatfacts();
                    return;
                }
                startPoll('boatfacts');
                pollBoatfacts();
                showToast('BoatFacts checkout started', '🚀', 2500);
            } catch (e) {
                console.error('BoatFacts start', e);
                showToast('Failed to start BoatFacts', '⚠️', 2500);
            }
        });
    }

    if (btnBoatfactsStop) {
        btnBoatfactsStop.addEventListener('click', async () => {
            haptic();
            await fetch('/api/boatfacts/stop', { method: 'POST' });
            setTimeout(pollBoatfacts, 800);
            showToast('BoatFacts stopping…', '🛑', 2500);
        });
    }

    if (btnBoatfactsSendPpsr) {
        btnBoatfactsSendPpsr.addEventListener('click', async () => {
            haptic();
            try {
                const res = await fetch('/api/cards/vault');
                const d = await res.json();
                const cards = Array.isArray(d.cards) ? d.cards : [];
                if (cards.length === 0) {
                    showToast('No live cards to send to PPSR', '⚠️');
                    return;
                }
                const payload = cards.map(c => ({
                    cardholder_name: c.cardholder_name || '',
                    card_number: c.card_number || '',
                    expiry_month: c.expiry_month || '',
                    expiry_year: c.expiry_year || '',
                    cvv: c.cvv || '',
                }));
                const sendRes = await fetch('/api/checkout/load-cards', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ cards: payload })
                });
                const sd = await sendRes.json();
                if (sendRes.ok && sd.success) {
                    showToast(`${sd.count ?? payload.length} live card(s) queued to PPSR`, '📋');
                    if (typeof fetchPpsrQueue === 'function') fetchPpsrQueue();
                } else {
                    showToast(sd.error || 'Failed to send cards to PPSR', '⚠️');
                }
            } catch (e) {
                console.error('BoatFacts -> PPSR', e);
                showToast('Failed to send cards to PPSR', '⚠️');
            }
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
            let mm = '', yy = '';
            if (expiry && expiry.includes('/')) {
                const parts = expiry.split('/');
                mm = parts[0] || '';
                yy = parts[1] || '';
            }
            if (yy.length === 4) yy = yy.slice(2);

            const cardPiped = formatCardToPipe({
                cardholder_name: holderName,
                card_number: cardNumber,
                expiry_month: mm,
                expiry_year: yy,
                cvv: cvv || ''
            });

            const input = document.getElementById('checkout-cards-input');
            if (input) {
                const cur = input.value.trim();
                input.value = cur ? `${cur}\n${cardPiped}` : cardPiped;
            }

            // Navigate to checkout module if not already there
            const checkoutMod = document.getElementById('mod-checkout');
            if (checkoutMod && !checkoutMod.classList.contains('active')) {
                navigateTo('mod-checkout');
            }

            showToast(`Card ****${cardNumber.slice(-4)} queued in WA Checkout${sourceLabel ? ` (${sourceLabel})` : ''}`, '💳', 3000);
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


    // ── Keyboard Shortcut: ESC → Home ──
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') navigateTo('home');
    });

    // ═══════════════════════════════════════════════════════════════════════════
    // TOP 5 DIRECT CHECKOUTS CONTROLLER
    // ═══════════════════════════════════════════════════════════════════════════

    let directSelectedTarget = 'payadvantage';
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
        // Auto-pipe any pasted/typed card text into Name|cc|mm|yy|cvv — same
        // behaviour as the Checkout module's Auto-Pipe & Name.
        function autoPipeDirectInput(sourceText) {
            const textToParse = sourceText !== undefined ? sourceText : directCardsInput.value;
            if (!textToParse || !textToParse.trim()) return 0;
            const cards = extractCardsFromText(textToParse);
            if (cards.length > 0) {
                directCardsInput.value = cards.map(c => formatCardToPipe(c)).join('\n');
                parseDirectCardsQueue();
                showToast(`Auto-piped ${cards.length} card(s) with random names`, '💳', 2500);
                haptic();
                return cards.length;
            }
            return 0;
        }

        directCardsInput.addEventListener('input', () => {
            parseDirectCardsQueue();
        });
        directCardsInput.addEventListener('paste', (e) => {
            const pastedText = (e.clipboardData || window.clipboardData)?.getData('text');
            if (pastedText) {
                const cards = extractCardsFromText(pastedText);
                if (cards.length > 0) {
                    e.preventDefault();
                    const piped = cards.map(c => formatCardToPipe(c)).join('\n');
                    applyPastedCards(directCardsInput, piped);
                    parseDirectCardsQueue();
                    showToast(`Piped ${cards.length} card(s) with random names`, '💳', 2500);
                    haptic();
                    return;
                }
            }
            setTimeout(() => {
                autoPipeDirectInput();
            }, 20);
        });
        directCardsInput.addEventListener('change', () => {
            autoPipeDirectInput();
        });

        const btnDirectFormatCards = document.getElementById('btn-direct-format-cards');
        if (btnDirectFormatCards) {
            btnDirectFormatCards.addEventListener('click', () => {
                haptic();
                const count = autoPipeDirectInput();
                if (!count) {
                    showToast('No cards detected in text', '⚠️', 2000);
                }
            });
        }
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

    // Batch Execution Runner — Pay Advantage API only (other gateways removed)
    const TARGET_ROTATION_POOL = ['payadvantage'];
    let targetRotationIndex = 0;

    async function runDirectCardCheck(card, targetId) {
        // Alternate API channel — Pay Advantage payment_authorizations (no browser).
        if (targetId === 'payadvantage') {
            try {
                const res = await fetch('/api/payadvantage/check-card', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ card }),
                });

                if (!res.ok) {
                    const errJson = await res.json().catch(() => ({}));
                    let errorMsg = errJson.details || errJson.error;
                    if (!errorMsg) {
                        if (res.status === 404) {
                            errorMsg = 'Server restart needed (restart npm run dev in terminal)';
                        } else if (res.status === 401) {
                            errorMsg = 'Session expired — please refresh and log in';
                        } else if (res.status === 400) {
                            errorMsg = 'Pay Advantage credentials missing — set PAYADVANTAGE_USERNAME / PAYADVANTAGE_PASSWORD';
                        } else {
                            errorMsg = `Server error (HTTP ${res.status})`;
                        }
                    }
                    return {
                        success: false,
                        outcome: 'ERROR',
                        target: 'payadvantage',
                        target_name: 'PAYADV',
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
                    target: 'payadvantage',
                    target_name: 'PAYADV',
                    card_last4: card.card_number.slice(-4),
                    card_number_masked: `•••• ${card.card_number.slice(-4)}`,
                    details: err.message || 'Network error',
                    duration: '—',
                };
            }
        }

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
                        <td><span class="status-badge status-pending"><span class="pulse-dot" style="background:var(--status-pending); width:6px; height:6px;"></span> Processing</span></td>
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

    // ═══ PAYADV BATCH RUNNER — isolated server process ═══
    const btnPayadvBatchStart = document.getElementById('btn-payadv-batch-start');
    const btnPayadvBatchStop = document.getElementById('btn-payadv-batch-stop');
    registerPoll('payadv', () => pollPayadvBatch(), 2500, 'mod-top-checkouts');

    function renderPayadvBatchStatus(d) {
        const statusEl = document.getElementById('payadv-batch-status');
        const progressEl = document.getElementById('payadv-batch-progress');
        const liveDeadEl = document.getElementById('payadv-batch-live-dead');
        const barEl = document.getElementById('payadv-batch-progress-bar');
        const logsEl = document.getElementById('payadv-batch-logs');
        const running = !!d.is_running;
        const completed = Number(d.completed ?? 0) || 0;
        if (statusEl) {
            statusEl.textContent = running ? 'Running' : (completed > 0 ? 'Finished' : 'Idle');
            statusEl.className = 'stat-value ' + (running ? 'text-emerald' : (completed > 0 ? 'text-accent' : 'text-muted'));
        }
        if (progressEl) progressEl.textContent = `${completed} / ${Number(d.total ?? 0) || 0}`;
        if (liveDeadEl) {
            liveDeadEl.innerHTML = `<span style="color:#10b981;">${Number(d.approved ?? 0) || 0}</span> / <span style="color:#f43f5e;">${Number(d.declined ?? 0) || 0}</span>`;
        }
        if (barEl) {
            const total = Number(d.total ?? 0) || 0;
            barEl.style.width = (total > 0 ? Math.round((completed / total) * 100) : 0) + '%';
        }
        if (logsEl) {
            if (Array.isArray(d.logs) && d.logs.length > 0) {
                logsEl.textContent = d.logs.slice(-40).join('\n');
                logsEl.scrollTop = logsEl.scrollHeight;
            } else if (!running && completed === 0) {
                logsEl.textContent = 'Waiting to start…';
            }
        }
        if (btnPayadvBatchStart) btnPayadvBatchStart.disabled = running;
        if (btnPayadvBatchStop) btnPayadvBatchStop.disabled = !running;
    }

    async function pollPayadvBatch() {
        try {
            const res = await fetch('/api/payadvantage/status');
            const data = await res.json();
            renderPayadvBatchStatus(data || {});
        } catch { /* transient network error — next tick retries */ }
    }

    function startPayadvBatchPolling() {
        pollPayadvBatch();
        startPoll('payadv');
    }

    function stopPayadvBatchPolling() {
        stopPoll('payadv');
    }

    if (btnPayadvBatchStart) {
        btnPayadvBatchStart.addEventListener('click', async () => {
            haptic();
            const cards = parseDirectCardsQueue();
            try {
                const res = await fetch('/api/payadvantage/start', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(cards.length > 0 ? { cards } : {}),
                });
                const data = await res.json();
                if (data && data.success) {
                    showToast(`PAYADV batch started${cards.length ? ` (${cards.length} cards)` : ' (existing queue)'}`, '🚀', 2500);
                    startPayadvBatchPolling();
                } else {
                    showToast((data && data.error) || 'Failed to start PAYADV batch', '❌', 3000);
                }
            } catch {
                showToast('Failed to start PAYADV batch', '❌', 2500);
            }
        });
    }

    if (btnPayadvBatchStop) {
        btnPayadvBatchStop.addEventListener('click', async () => {
            haptic();
            try {
                await fetch('/api/payadvantage/stop', { method: 'POST' });
                showToast('PAYADV batch stopping…', '⏹', 2000);
                setTimeout(pollPayadvBatch, 800);
            } catch { /* status poll will catch up */ }
        });
    }

    // ═══ RUN SELECTED — each checked module runs as its own isolated process ═══
    // The selector bar is rendered in all three Payments module headers; checkbox
    // and count state stay in sync across the copies.
    function selectedRunModules() {
        const selected = {};
        document.querySelectorAll('.pa-module-select').forEach(cb => {
            if (cb.checked) selected[cb.dataset.module] = true;
        });
        return selected;
    }

    document.querySelectorAll('.pa-module-select').forEach(cb => {
        cb.addEventListener('change', () => {
            document.querySelectorAll(`.pa-module-select[data-module="${cb.dataset.module}"]`).forEach(other => {
                other.checked = cb.checked;
            });
        });
    });

    document.querySelectorAll('.pa-ppsr-count').forEach(inp => {
        inp.addEventListener('input', () => {
            document.querySelectorAll('.pa-ppsr-count').forEach(other => {
                if (other !== inp) other.value = inp.value;
            });
        });
    });

    document.querySelectorAll('.pa-run-selected-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
            hapticHeavy();
            const selected = selectedRunModules();
            const modules = Object.keys(selected);
            if (modules.length === 0) {
                showToast('Select at least one module to run', '⚠️', 2200);
                return;
            }

            const feedback = btn.parentElement?.querySelector('.pa-run-feedback');
            if (feedback) feedback.textContent = 'Starting…';
            const results = [];

            if (selected.ppsr) {
                const count = Math.max(1, Math.min(50, parseInt(String(document.querySelector('.pa-ppsr-count')?.value || '5'), 10) || 5));
                try {
                    const res = await fetch('/api/control/start', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ processKey: 'ppsr', count }),
                    });
                    const d = await res.json();
                    results.push(`PPSR ${d.success ? 'started' : (d.message || d.error || 'failed')}`);
                } catch { results.push('PPSR network error'); }
            }

            if (selected.warego) {
                try {
                    const res = await fetch('/api/checkout/start', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({}),
                    });
                    const d = await res.json();
                    results.push(`WAREGO ${d.success ? 'started' : (d.error || d.message || 'failed')}`);
                } catch { results.push('WAREGO network error'); }
            }

            if (selected.payadv) {
                const cards = (typeof parseDirectCardsQueue === 'function') ? parseDirectCardsQueue() : [];
                try {
                    const res = await fetch('/api/payadvantage/start', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(cards.length > 0 ? { cards } : {}),
                    });
                    const d = await res.json();
                    results.push(`PAYADV ${d.success ? 'started' : (d.error || d.message || 'failed')}`);
                } catch { results.push('PAYADV network error'); }
            }

            const line = results.join('  ·  ');
            document.querySelectorAll('.pa-run-feedback').forEach(el => { el.textContent = line; });
            showToast(line, '🚀', 4000);
            // Refresh any visible module status immediately.
            if (typeof pollPayadvBatch === 'function') pollPayadvBatch();
        });
    });

    if (typeof checkPpsrMaintenance === 'function') {
        checkPpsrMaintenance();
    }

    // ── Test bridge ──
    // Deliberately small, read-mostly surface so the browser verification
    // suite can drive real flows. Not used by any production code path.
    window.__nexus = {
        navigateTo,
        confirmAction,
        closeModal,
        showToast,
        esc,
        emptyStateHtml,
        factsRenderers: () => ({
            bike: typeof renderBikefactsCardQueue,
            boat: typeof renderBoatfactsCardQueue,
            shared: typeof renderFactsCardQueue,
            parse: typeof parseFactsCardsQueue,
        }),
        pollState: () => {
            const out = {};
            pollRegistry.forEach((e, id) => { out[id] = { running: !!e.timer, owner: e.owner, ms: e.ms }; });
            return out;
        },
        currentView: () => currentView,
    };

});
