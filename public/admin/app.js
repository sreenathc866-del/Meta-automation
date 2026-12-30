// --- Security & PIN Authentication State ---
// Safe storage helpers (Edge Tracking Prevention / iOS Private Mode can block storage)
function safeSessionGet(key) {
    try { return sessionStorage.getItem(key); } catch (e) { return null; }
}
function safeSessionSet(key, val) {
    try { sessionStorage.setItem(key, val); } catch (e) {}
}
function safeSessionRemove(key) {
    try { sessionStorage.removeItem(key); } catch (e) {}
}
function safeLocalRemove(key) {
    try { localStorage.removeItem(key); } catch (e) {}
}

// Using sessionStorage so the session is automatically cleared when the browser or tab is closed
let adminToken = safeSessionGet('street_talks_admin_token') || null;
let enteredPin = '';
let isSubmittingPin = false;
let keypadInitialized = false;

// Attach authorization token to all fetch calls automatically
const originalFetch = window.fetch;
window.fetch = function(url, options = {}) {
    options = options || {};
    options.headers = options.headers || {};
    
    // Normalize headers object
    if (adminToken) {
        if (options.headers instanceof Headers) {
            options.headers.set('Authorization', `Bearer ${adminToken}`);
        } else if (Array.isArray(options.headers)) {
            options.headers.push(['Authorization', `Bearer ${adminToken}`]);
        } else {
            options.headers['Authorization'] = `Bearer ${adminToken}`;
        }
    }
    
    return originalFetch(url, options).then(res => {
        if (res.status === 401 && !String(url).includes('/auth/')) {
            // Unauthorized / expired session -> show PIN lock
            showPinOverlay();
        }
        return res;
    });
};

function showPinOverlay() {
    if (isSubmittingPin) return;
    enteredPin = '';
    updatePinDots();
    const overlay = document.getElementById('pin-lock-overlay');
    if (overlay) overlay.style.display = 'flex';
    closeForgotPinView();
}

function hidePinOverlay() {
    const overlay = document.getElementById('pin-lock-overlay');
    if (overlay) overlay.style.display = 'none';
}

function setPinStatusMessage(msg, isError = true) {
    const errorEl = document.getElementById('pin-error-msg');
    if (!errorEl) return;
    errorEl.style.color = isError ? '#f87171' : '#94a3b8';
    errorEl.innerText = msg || '';
}

function updatePinDots() {
    for (let i = 0; i < 6; i++) {
        const dot = document.getElementById(`dot-${i}`);
        if (!dot) continue;
        if (i < enteredPin.length) {
            dot.classList.add('filled');
        } else {
            dot.classList.remove('filled', 'success');
        }
    }
}

async function handlePinInput(digit) {
    if (isSubmittingPin || enteredPin.length >= 6) return;
    enteredPin += String(digit);
    updatePinDots();
    setPinStatusMessage('');

    if (enteredPin.length === 6) {
        await submitPin();
    }
}

function handlePinBackspace() {
    if (isSubmittingPin) return;
    if (enteredPin.length > 0) {
        enteredPin = enteredPin.slice(0, -1);
        updatePinDots();
        setPinStatusMessage('');
    }
}

function clearPin(keepMessage = false) {
    if (isSubmittingPin) return;
    enteredPin = '';
    updatePinDots();
    if (!keepMessage) {
        setPinStatusMessage('');
    }
}

async function submitPin() {
    if (isSubmittingPin) return;
    isSubmittingPin = true;

    const dotsContainer = document.getElementById('pin-dots-container');
    setPinStatusMessage('Verifying PIN...', false);

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 15000) : null;

    try {
        const res = await originalFetch('/api/admin/auth/verify-pin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pin: enteredPin }),
            signal: controller ? controller.signal : undefined
        });

        let data = {};
        try {
            data = await res.json();
        } catch (parseErr) {
            data = { error: `Server returned invalid response (HTTP ${res.status}). Make sure the backend server is running.` };
        }

        if (res.ok && data.success && data.token) {
            adminToken = data.token;
            // Store only in sessionStorage so it clears on browser close (wrapped safely)
            safeSessionSet('street_talks_admin_token', adminToken);
            safeLocalRemove('street_talks_admin_token'); // clean legacy localStorage
            setPinStatusMessage('');

            // Success animation: glow green
            for (let i = 0; i < 6; i++) {
                const dot = document.getElementById(`dot-${i}`);
                if (dot) dot.classList.add('success');
            }

            setTimeout(() => {
                isSubmittingPin = false;
                enteredPin = '';
                updatePinDots();
                hidePinOverlay();
                fetchLeads();
                fetchConnectedAccounts().catch(() => {});
                fetchAdCampaigns().catch(() => {});
            }, 250);
        } else {
            // Error shake animation — keep error message visible!
            if (dotsContainer) dotsContainer.classList.add('shake-animation');
            setPinStatusMessage(data.error || 'Incorrect PIN. Please try again.', true);
            setTimeout(() => {
                if (dotsContainer) dotsContainer.classList.remove('shake-animation');
                isSubmittingPin = false;
                enteredPin = '';
                updatePinDots();
            }, 450);
        }
    } catch (err) {
        isSubmittingPin = false;
        enteredPin = '';
        updatePinDots();
        if (dotsContainer) {
            dotsContainer.classList.add('shake-animation');
            setTimeout(() => dotsContainer.classList.remove('shake-animation'), 450);
        }
        const msg = (err && err.name === 'AbortError')
            ? 'Server took too long to respond (waking up). Please enter PIN again.'
            : 'Cannot connect to server. Check internet or run node server.js.';
        setPinStatusMessage(msg, true);
    } finally {
        if (timeoutId) clearTimeout(timeoutId);
    }
}

function logoutAdmin() {
    safeSessionRemove('street_talks_admin_token');
    safeLocalRemove('street_talks_admin_token');
    adminToken = null;
    isSubmittingPin = false;
    showPinOverlay();
}

// Support instant zero-latency touch and pointer events on mobile keypad
function initKeypadListeners() {
    if (keypadInitialized) return;
    const keypadGrid = document.getElementById('pin-keypad-grid');
    if (!keypadGrid) return;
    keypadInitialized = true;

    let lastPointerDownTs = 0;

    function triggerKeypadButton(btn) {
        if (!btn) return;
        if (btn.hasAttribute('data-pin')) {
            const digit = btn.getAttribute('data-pin');
            handlePinInput(digit);
        } else if (btn.id === 'pin-btn-backspace') {
            handlePinBackspace();
        } else if (btn.id === 'pin-btn-clear') {
            clearPin(false);
        }
    }

    // Use pointerdown to eliminate 300ms mobile touch delay
    keypadGrid.addEventListener('pointerdown', (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        lastPointerDownTs = Date.now();
        e.preventDefault(); // Prevent virtual click synthesis & double-tap delay
        triggerKeypadButton(btn);
    }, { passive: false });

    // Fallback click listener for keyboard/accessibility/browsers without pointerdown
    keypadGrid.addEventListener('click', (e) => {
        if (Date.now() - lastPointerDownTs < 450) return;
        const btn = e.target.closest('button');
        if (!btn) return;
        triggerKeypadButton(btn);
    });
}

// Attach listeners once DOM is ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initKeypadListeners);
} else {
    initKeypadListeners();
}

// Support physical keyboard digit input for desktop users (only when keypad is active)
document.addEventListener('keydown', (e) => {
    const overlay = document.getElementById('pin-lock-overlay');
    if (!overlay || overlay.style.display === 'none') return;
    const forgotView = document.getElementById('forgot-pin-view');
    if (forgotView && forgotView.style.display !== 'none') return;
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    if (e.key >= '0' && e.key <= '9') {
        handlePinInput(e.key);
    } else if (e.key === 'Backspace') {
        handlePinBackspace();
    } else if (e.key === 'Escape') {
        clearPin(false);
    }
});

// ============================================
// Lock Screen: Forgot PIN OTP Reset Flow (Zero-Code Dynamic Recovery)
// ============================================
async function openForgotPinView() {
    const keypadView = document.getElementById('pin-keypad-view');
    const forgotView = document.getElementById('forgot-pin-view');
    const step1 = document.getElementById('forgot-pin-step1');
    const step2 = document.getElementById('forgot-pin-step2');
    const statusEl = document.getElementById('forgot-pin-status');
    const hintEl = document.getElementById('forgot-pin-hint');

    if (keypadView) keypadView.style.display = 'none';
    if (forgotView) forgotView.style.display = 'block';
    if (step1) step1.style.display = 'block';
    if (step2) step2.style.display = 'none';
    if (statusEl) statusEl.innerText = '';
    ['forgot-otp-input', 'forgot-new-pin-input', 'forgot-confirm-pin-input'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });

    if (hintEl) hintEl.innerText = 'Checking configured recovery channels...';
    try {
        const res = await originalFetch('/api/admin/auth/forgot-pin/info');
        const data = await res.json();
        if (data.success && hintEl) {
            const parts = [];
            if (data.maskedEmail) parts.push(`Email (${data.maskedEmail})`);
            if (data.maskedPhone) parts.push(`WhatsApp (${data.maskedPhone})`);
            hintEl.innerText = parts.length > 0
                ? `We will send a 6-digit OTP to your ${parts.join(' and ')}.`
                : 'No recovery Email or WhatsApp configured yet. Configure them in Settings -> Alerts or Render env vars.';
        }
    } catch (e) {
        if (hintEl) hintEl.innerText = 'We will send a 6-digit OTP to your configured owner Email & WhatsApp.';
    }
}

function closeForgotPinView() {
    const keypadView = document.getElementById('pin-keypad-view');
    const forgotView = document.getElementById('forgot-pin-view');
    if (keypadView) keypadView.style.display = 'flex';
    if (forgotView) forgotView.style.display = 'none';
}

async function requestForgotPinOtp() {
    const btn = document.getElementById('forgot-send-otp-btn');
    const statusEl = document.getElementById('forgot-pin-status');
    const step1 = document.getElementById('forgot-pin-step1');
    const step2 = document.getElementById('forgot-pin-step2');

    if (btn) { btn.disabled = true; btn.innerText = 'Sending OTP...'; }
    if (statusEl) { statusEl.style.color = '#94a3b8'; statusEl.innerText = 'Sending 6-digit OTP...'; }

    try {
        const res = await originalFetch('/api/admin/auth/forgot-pin/request', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            throw new Error(data.error || 'Failed to send reset OTP.');
        }

        const sentVia = [];
        if (data.emailSent && data.maskedEmail) sentVia.push(`Email (${data.maskedEmail})`);
        if (data.whatsappSent && data.maskedPhone) sentVia.push(`WhatsApp (${data.maskedPhone})`);
        if (statusEl) {
            statusEl.style.color = '#34d399';
            statusEl.innerText = `✅ OTP sent to ${sentVia.join(' & ') || 'your recovery contact'}! Valid for 10 mins.`;
        }
        if (step1) step1.style.display = 'none';
        if (step2) step2.style.display = 'flex';
        const otpInput = document.getElementById('forgot-otp-input');
        if (otpInput) otpInput.focus();
    } catch (err) {
        if (statusEl) {
            statusEl.style.color = '#f87171';
            statusEl.innerText = err.message || 'Could not send OTP.';
        }
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = '📩 Send 6-Digit Reset OTP'; }
    }
}

async function submitForgotPinReset() {
    const otp = (document.getElementById('forgot-otp-input')?.value || '').trim();
    const newPin = (document.getElementById('forgot-new-pin-input')?.value || '').trim();
    const confirmPin = (document.getElementById('forgot-confirm-pin-input')?.value || '').trim();
    const statusEl = document.getElementById('forgot-pin-status');
    const btn = document.getElementById('forgot-verify-btn');

    if (!/^\d{6}$/.test(otp)) {
        if (statusEl) { statusEl.style.color = '#f87171'; statusEl.innerText = 'Please enter the 6-digit OTP code.'; }
        return;
    }
    if (!/^\d{6}$/.test(newPin)) {
        if (statusEl) { statusEl.style.color = '#f87171'; statusEl.innerText = 'New PIN must be exactly 6 digits.'; }
        return;
    }
    if (newPin !== confirmPin) {
        if (statusEl) { statusEl.style.color = '#f87171'; statusEl.innerText = 'New PIN and Confirm PIN do not match.'; }
        return;
    }

    if (btn) { btn.disabled = true; btn.innerText = 'Verifying...'; }
    if (statusEl) { statusEl.style.color = '#94a3b8'; statusEl.innerText = 'Verifying OTP & saving new PIN...'; }

    try {
        const res = await originalFetch('/api/admin/auth/forgot-pin/verify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ otp, newPin })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success || !data.token) {
            throw new Error(data.error || 'OTP verification failed.');
        }

        adminToken = data.token;
        safeSessionSet('street_talks_admin_token', adminToken);
        safeLocalRemove('street_talks_admin_token');

        if (statusEl) { statusEl.style.color = '#34d399'; statusEl.innerText = '✅ PIN reset! Unlocking dashboard...'; }
        setTimeout(() => {
            closeForgotPinView();
            hidePinOverlay();
            fetchLeads();
            fetchConnectedAccounts().catch(() => {});
            fetchAdCampaigns().catch(() => {});
        }, 450);
    } catch (err) {
        if (statusEl) { statusEl.style.color = '#f87171'; statusEl.innerText = err.message || 'Reset failed.'; }
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = '🔓 Reset PIN & Unlock'; }
    }
}

// Check existing session token on startup
async function checkAuthOnStartup() {
    if (!adminToken) {
        if (enteredPin.length === 0 && !isSubmittingPin) showPinOverlay();
        return;
    }
    
    try {
        const res = await originalFetch('/api/admin/auth/validate-session', {
            headers: { 'Authorization': `Bearer ${adminToken}` }
        });
        if (res.ok) {
            hidePinOverlay();
            fetchLeads();
            fetchConnectedAccounts().catch(() => {});
            fetchAdCampaigns().catch(() => {});
        } else {
            if (enteredPin.length === 0 && !isSubmittingPin) showPinOverlay();
        }
    } catch (e) {
        if (enteredPin.length === 0 && !isSubmittingPin) showPinOverlay();
    }
}

window.handlePinInput = handlePinInput;
window.handlePinBackspace = handlePinBackspace;
window.clearPin = clearPin;
window.logoutAdmin = logoutAdmin;

// --- Dark Mode Logic + Dynamic iOS Theme Color Sync ---
function syncIosThemeColor(isDark) {
    const inChat = document.body.classList.contains('in-chat-view');
    const color = isDark
        ? (inChat ? '#202c33' : '#111b21')
        : (inChat ? '#f0f2f5' : '#ffffff');
    document.documentElement.classList.toggle('dark-mode-root', isDark);
    document.documentElement.style.backgroundColor = color;
    const shield = document.getElementById('ios-status-bar-shield');
    if (shield) shield.style.backgroundColor = color;
    let metaTheme = document.getElementById('meta-theme-color') || document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', color);
    let appleStatus = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
    if (appleStatus) appleStatus.setAttribute('content', isDark ? 'black' : 'default');
}

function toggleDarkMode() {
    document.body.classList.toggle('dark-mode');
    const isDark = document.body.classList.contains('dark-mode');
    try { localStorage.setItem('theme', isDark ? 'dark' : 'light'); } catch (e) {}
    syncIosThemeColor(isDark);
    if (typeof applyWallpaperToChat === 'function') applyWallpaperToChat(draftWallpaper);
    
    // Update icon
    const iconPath = isDark 
        ? '<path stroke-linecap="round" stroke-linejoin="round" d="M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z" />' 
        : '<path stroke-linecap="round" stroke-linejoin="round" d="M21.752 15.002A9.718 9.718 0 0118 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 003 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 009.002-5.998z" />';
    
    document.getElementById('theme-icon').innerHTML = iconPath;
}

// Initialize theme on load
document.addEventListener('DOMContentLoaded', () => {
    let isDark = false;
    try { isDark = localStorage.getItem('theme') === 'dark'; } catch (e) {}
    if (isDark) {
        document.body.classList.add('dark-mode');
        const iconEl = document.getElementById('theme-icon');
        if (iconEl) iconEl.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" d="M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z" />';
    }
    syncIosThemeColor(isDark);
    if (typeof loadSavedWallpaper === 'function') loadSavedWallpaper();
});

let currentLeadId = null;
let isAiPaused = false;
let currentFilter = 'INBOX'; // 'INBOX', 'UNREAD', 'HIGH', 'NOT_CALLED', 'NOT_TAKEN', 'SPAM', 'BROADCASTS'
let currentSearchQuery = '';
let allLeadsCache = [];

// CRM Pipeline State
let crmSourceTab = 'ALL'; // 'ALL', 'AD', 'WHATSAPP', 'MANUAL'
let crmFilter = 'ALL'; // 'ALL' or any CRM_STAGES key
let crmPriorityFilter = 'ALL'; // 'ALL', 'HIGH', 'MEDIUM', 'LOW'
let crmMonthFilter = 'ALL'; // 'ALL' or 'YYYY-MM'
let crmSearchQuery = '';
let crmSortMode = 'RECENT'; // 'RECENT', 'NEWEST', 'SCORE_DESC', 'NAME_ASC'
let lastCrmMonthsKey = '';

const CRM_STAGES = [
    { key: 'NEW_LEAD', label: 'New Lead', cssClass: 'stage-new' },
    { key: 'CALLED_NO_RESPONSE', label: 'Called, No Response', cssClass: 'stage-noresp' },
    { key: 'CONTACTED', label: 'Contacted', cssClass: 'stage-contacted' },
    { key: 'CONNECTED_WHATSAPP', label: 'Connected via WhatsApp', cssClass: 'stage-whatsapp' },
    { key: 'INTERESTED', label: 'Interested', cssClass: 'stage-interested' },
    { key: 'FOLLOW_UP', label: 'Follow-Up Needed', cssClass: 'stage-followup' },
    { key: 'QUOTATION_SENT', label: 'Quotation Sent', cssClass: 'stage-quotation' },
    { key: 'AWAITING_DECISION', label: 'Awaiting Decision', cssClass: 'stage-awaiting' },
    { key: 'TOKEN_RECEIVED', label: 'Token Received', cssClass: 'stage-token' },
    { key: 'CONVERTED', label: 'Converted (Deal Won)', cssClass: 'stage-converted' },
    { key: 'NOT_INTERESTED', label: 'Not Interested (Deal Lost)', cssClass: 'stage-lost' },
    { key: 'SPAM', label: 'Spam', cssClass: 'stage-spam' }
];
const CRM_STAGE_MAP = Object.fromEntries(CRM_STAGES.map((s) => [s.key, s]));

function getLeadCrmStage(lead) {
    if (!lead) return 'NEW_LEAD';
    const explicit = String(lead.crm_stage || '').toUpperCase();
    if (CRM_STAGE_MAP[explicit]) return explicit;
    if (isLeadSpam(lead)) return 'SPAM';
    const cs = String(lead.call_status || '').toUpperCase();
    if (cs === 'NOT_TAKEN') return 'CALLED_NO_RESPONSE';
    if (cs === 'CALLED' || lead.called === true) return 'CONTACTED';
    return 'NEW_LEAD';
}

function getLeadSourceCategory(lead) {
    const src = String(lead?.source || '').toUpperCase();
    if (src.includes('META') || src.includes('AD') || src === 'FACEBOOK' || src === 'INSTAGRAM') return 'AD';
    if (src === 'MANUAL' || src === 'PHONE_CALL' || src === 'WALK_IN' || src === 'REFERRAL' || src === 'WEBSITE') return 'MANUAL';
    return 'WHATSAPP';
}

// Score System Helpers (75-100 = High, 45-74 = Medium, 0-44 = Low)
function getLeadScore(lead) {
    if (!lead) return 0;
    if (lead.lead_score !== undefined && lead.lead_score !== null && Number.isFinite(Number(lead.lead_score))) {
        return Math.max(0, Math.min(100, Math.round(Number(lead.lead_score))));
    }
    const legacy = String(lead.lead_status || '').toUpperCase();
    if (legacy === 'HOT' || legacy === 'HIGH') return 85;
    if (legacy === 'WARM' || legacy === 'MEDIUM') return 55;
    if (legacy === 'COLD') return 25;
    return 15;
}

function getScoreMeta(score) {
    const s = Math.max(0, Math.min(100, Math.round(Number(score) || 0)));
    if (s >= 75) {
        return { score: s, tier: 'HIGH', label: 'High', fullLabel: 'High Score (75+)', badgeClass: 'score-high', isHigh: true };
    }
    if (s >= 45) {
        return { score: s, tier: 'MEDIUM', label: 'Medium', fullLabel: 'Medium (45–74)', badgeClass: 'score-medium', isHigh: false };
    }
    return { score: s, tier: 'LOW', label: 'Low', fullLabel: 'Low (0–44)', badgeClass: 'score-low', isHigh: false };
}

function isLeadSpam(lead) {
    return Boolean(lead && (lead.is_spam === true || String(lead.lead_status || '').toUpperCase() === 'SPAM'));
}

function formatLeadScoreBadge(lead) {
    if (!lead) return '';
    if (isLeadSpam(lead)) {
        return `<span class="status-badge SPAM">🚫 SPAM</span>`;
    }
    if (lead.lead_status === 'BROADCAST' && !lead.last_message_sender) {
        return `<span class="status-badge BROADCAST">📣 Broadcast</span>`;
    }
    const meta = getScoreMeta(getLeadScore(lead));
    return `<span class="status-badge ${meta.badgeClass}">${meta.isHigh ? '⭐ ' : ''}${meta.score} · ${meta.label}</span>`;
}

function isLeadDealWon(lead) {
    return Boolean(lead && getLeadCrmStage(lead) === 'CONVERTED');
}

function formatDetailHeaderBadges(lead) {
    if (!lead) return '';
    const callStatus = lead.call_status || (lead.called === true ? 'CALLED' : 'NOT_CALLED');
    const calledHeaderBadge = callStatus === 'CALLED'
        ? `<span class="detail-badge-pill" style="background: #10b981; color: white;">📞 CALLED</span>`
        : (callStatus === 'NOT_TAKEN'
            ? `<span class="detail-badge-pill" style="background: #f59e0b; color: white;">📵 NOT TAKEN</span>`
            : `<span class="detail-badge-pill" style="background: #ef4444; color: white;">NOT CALLED</span>`);
    const dealWonBadge = isLeadDealWon(lead)
        ? `<span class="detail-badge-pill" style="background: #059669; color: white; font-weight: 800;">🏆 DEAL WON</span>`
        : '';
    return `${dealWonBadge}${calledHeaderBadge}${formatLeadScoreBadge(lead)}`;
}

function escapeHtmlSafe(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Format any phone number into strict E.164 format (+<countryCode><number>) so ALL SIM carriers (Jio, Airtel, Vi, BSNL, international) dial reliably
function formatDialablePhone(raw) {
    if (!raw) return '';
    const trimmed = String(raw).trim();
    const hasPlus = trimmed.startsWith('+');
    let digits = trimmed.replace(/\D/g, '');
    if (!digits) return '';

    // Handle international prefix "00" (e.g., 0091... or 00971...)
    if (digits.startsWith('00') && digits.length > 10) {
        digits = digits.slice(2);
    }
    // Fix common typo "+91 0XXXXXXXXXX" (13 digits starting with 910)
    if (digits.length === 13 && digits.startsWith('910')) {
        return `+91${digits.slice(3)}`;
    }
    // 11-digit Indian trunk format starting with 0 (e.g., 08129210717)
    if (digits.length === 11 && digits.startsWith('0')) {
        return `+91${digits.slice(1)}`;
    }
    // 10-digit Indian local mobile number (e.g., 8129210717)
    if (digits.length === 10) {
        return `+91${digits}`;
    }
    // Already includes country code (e.g., 918129210717, 97334448967, 971501234567, 14155551234)
    if (hasPlus || digits.length >= 11) {
        return `+${digits}`;
    }
    return digits;
}

function formatDisplayPhone(raw) {
    if (!raw) return '-';
    const dialable = formatDialablePhone(raw);
    const digits = dialable.replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) {
        return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
    }
    return dialable || String(raw);
}

const WA_AVATAR_COLORS = ['#00a884', '#0284c7', '#7c3aed', '#d97706', '#db2777', '#059669', '#4f46e5', '#0d9488'];

function getWhatsAppAvatar(name, phone) {
    const clean = String(name || '').replace(/[^\p{L}\p{N}\s]/gu, '').trim();
    let initials = '';
    if (clean) {
        const parts = clean.split(/\s+/).filter(Boolean);
        initials = parts.length >= 2 ? (parts[0][0] + parts[1][0]).toUpperCase() : clean.slice(0, 2).toUpperCase();
    } else {
        const digits = String(phone || '').replace(/\D/g, '');
        initials = digits.slice(-2) || '?';
    }
    const seed = String(phone || name || '0');
    let hash = 0;
    for (let i = 0; i < seed.length; i++) hash = seed.charCodeAt(i) + ((hash << 5) - hash);
    const color = WA_AVATAR_COLORS[Math.abs(hash) % WA_AVATAR_COLORS.length];
    return { initials, color };
}

function setFilter(filterType) {
    currentFilter = filterType;
    const btnMap = {
        INBOX: 'filter-inbox-btn',
        UNREAD: 'filter-unread-btn',
        HIGH: 'filter-high-btn',
        NOT_CALLED: 'filter-not-called-btn',
        NOT_TAKEN: 'filter-not-taken-btn',
        SPAM: 'filter-spam-btn',
        BROADCASTS: 'filter-broadcasts-btn'
    };
    Object.entries(btnMap).forEach(([key, id]) => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('active', key === filterType);
    });
    renderLeads();
}

let isFetchingLeads = false;
let lastKnownMessagesCount = 0;

async function fetchLeads(silent = false) {
    if (isFetchingLeads) return;
    isFetchingLeads = true;
    try {
        const response = await fetch('/api/admin/leads');
        if (!response.ok) throw new Error('Failed to fetch leads');
        allLeadsCache = await response.json();
        renderLeads();
        renderCrmPanel();
        if (typeof checkPendingPostCall === 'function') checkPendingPostCall(true);
        
        // If a lead is currently selected, refresh its conversation and live score/name header
        if (currentLeadId) {
            const activeLead = allLeadsCache.find(l => l.id === currentLeadId);
            if (activeLead) {
                const detailName = document.getElementById('detail-name');
                if (detailName) detailName.innerText = activeLead.customer_name || 'Unknown User';
                const drawerScore = document.getElementById('drawer-score');
                if (drawerScore) {
                    const meta = getScoreMeta(getLeadScore(activeLead));
                    drawerScore.innerText = `${meta.score}/100 (${meta.fullLabel})`;
                }
                const detailBadges = document.getElementById('detail-badges');
                if (detailBadges) {
                    detailBadges.innerHTML = formatDetailHeaderBadges(activeLead);
                }
            }
            refreshActiveConversation();
        }
    } catch (error) {
        if (!silent) {
            console.error('Error fetching leads:', error);
            document.getElementById('leads-list').innerHTML = '<div class="loading">Error loading leads.</div>';
        }
    } finally {
        isFetchingLeads = false;
    }
}

async function refreshActiveConversation() {
    if (!currentLeadId) return;
    try {
        const response = await fetch(`/api/admin/leads/${currentLeadId}/conversations`);
        if (!response.ok) return;
        let messages = await response.json();
        messages.sort((a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0));

        // Only redraw if the number of messages or content changed
        if (messages.length !== lastKnownMessagesCount) {
            lastKnownMessagesCount = messages.length;
            renderConversationMessages(messages);
        }
    } catch (e) {
        // Silent fail for polling
    }
}

// Authentic WhatsApp Date & Time Formatting Helpers
function getCalendarDayDiff(dateObj) {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const targetStart = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
    return Math.round((todayStart - targetStart) / 86400000);
}

function getLocalDateKey(ts) {
    const d = new Date(ts || Date.now());
    if (isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function formatWhatsAppTime(ts) {
    const d = new Date(ts || Date.now());
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
}

function formatWhatsAppListDate(ts) {
    const d = new Date(ts || Date.now());
    if (isNaN(d.getTime())) return '';
    const diff = getCalendarDayDiff(d);
    if (diff === 0) return formatWhatsAppTime(d);
    if (diff === 1) return 'Yesterday';
    if (diff >= 2 && diff <= 6) {
        return d.toLocaleDateString([], { weekday: 'long' });
    }
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
}

function formatWhatsAppChatDatePill(ts) {
    const d = new Date(ts || Date.now());
    if (isNaN(d.getTime())) return '';
    const diff = getCalendarDayDiff(d);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    const now = new Date();
    if (d.getFullYear() === now.getFullYear()) {
        // Exact iPhone WhatsApp style: "Fri, 4 Dec"
        const wk = d.toLocaleDateString('en-GB', { weekday: 'short' });
        const dm = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
        return `${wk}, ${dm}`;
    }
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function appendTodayDividerIfNeeded(chatWindow) {
    if (!chatWindow) return chatWindow;
    const todayKey = getLocalDateKey(Date.now());
    const groups = chatWindow.querySelectorAll('.wa-day-group');
    const lastGroup = groups.length ? groups[groups.length - 1] : null;
    if (lastGroup && lastGroup.getAttribute('data-date-key') === todayKey) {
        return lastGroup;
    }
    const group = document.createElement('div');
    group.className = 'wa-day-group';
    group.setAttribute('data-date-key', todayKey);
    group.innerHTML = `<div class="wa-date-divider"><span class="wa-date-pill">Today</span></div>`;
    chatWindow.appendChild(group);
    return group;
}

function renderLeads() {
    const listEl = document.getElementById('leads-list');
    listEl.innerHTML = '';
    
    let highScoreCount = 0;
    let broadcastCount = 0;
    let totalInboxUnread = 0;
    let unreadChatsCount = 0;
    
    allLeadsCache.forEach(lead => {
        const score = getLeadScore(lead);
        if (score >= 75 && !isLeadSpam(lead) && lead.lead_status !== 'BROADCAST') highScoreCount++;
        if (lead.lead_status === 'BROADCAST') broadcastCount++;
        if (lead.lead_status !== 'BROADCAST') {
            const u = Number(lead.unread_count || 0);
            totalInboxUnread += u;
            if (u > 0) unreadChatsCount++;
        }
    });

    // Update PWA Home Screen / Dock App Icon Red Badge Count (1 per unread chat, like WhatsApp)
    if ('setAppBadge' in navigator) {
        if (unreadChatsCount > 0) {
            navigator.setAppBadge(unreadChatsCount).catch(() => {});
        } else if ('clearAppBadge' in navigator) {
            navigator.clearAppBadge().catch(() => {});
        }
    }
    
    let leadsToRender = allLeadsCache;
    if (currentFilter === 'BROADCASTS') {
        leadsToRender = allLeadsCache.filter(l => l.has_received_broadcast === true || l.lead_status === 'BROADCAST');
    } else {
        // Non-broadcast inbox filters
        leadsToRender = allLeadsCache.filter(l => l.lead_status !== 'BROADCAST');
        if (currentFilter === 'UNREAD') {
            leadsToRender = leadsToRender.filter(l => Number(l.unread_count || 0) > 0);
        } else if (currentFilter === 'HIGH') {
            leadsToRender = leadsToRender.filter(l => getLeadScore(l) >= 75 && !isLeadSpam(l));
        } else if (currentFilter === 'NOT_CALLED') {
            leadsToRender = leadsToRender.filter(l => {
                const cs = l.call_status || (l.called === true ? 'CALLED' : 'NOT_CALLED');
                return cs === 'NOT_CALLED';
            });
        } else if (currentFilter === 'NOT_TAKEN') {
            leadsToRender = leadsToRender.filter(l => l.call_status === 'NOT_TAKEN');
        } else if (currentFilter === 'SPAM') {
            leadsToRender = leadsToRender.filter(l => isLeadSpam(l));
        }
    }

    if (currentSearchQuery) {
        const q = currentSearchQuery.toLowerCase();
        leadsToRender = leadsToRender.filter(l => {
            const haystack = `${l.customer_name || ''} ${l.phone_number || ''} ${l.business_type || ''} ${l.service_required || ''} ${l.last_message || ''}`.toLowerCase();
            return haystack.includes(q);
        });
    }

    // Strict WhatsApp chat order: always sort by actual message timestamp (never by call/CRM edits)
    const getChatMessageTs = (l) => new Date(l.last_message_at || l.updated_at || l.created_at || 0).getTime();
    leadsToRender = [...leadsToRender].sort((a, b) => getChatMessageTs(b) - getChatMessageTs(a));

    if (leadsToRender.length === 0) {
        listEl.innerHTML = `<div style="padding: 2.5rem 1rem; text-align: center; color: var(--text-secondary); font-size: 0.9rem;">No chats match this filter.</div>`;
    }
    
    leadsToRender.forEach(lead => {
        const card = document.createElement('div');
        const isActive = (currentLeadId === lead.id);
        const unreadCount = Number(lead.unread_count || 0);
        const avatar = getWhatsAppAvatar(lead.customer_name, lead.phone_number);
        
        card.className = `lead-card ${isActive ? 'active' : ''} ${unreadCount > 0 ? 'unread-lead' : ''}`;
        card.onclick = () => loadLeadDetail(lead);
        
        const timeStr = formatWhatsAppListDate(lead.last_message_at || lead.updated_at || lead.created_at || Date.now());
        
        // Unread badge circle (WhatsApp green)
        const unreadBadgeHtml = unreadCount > 0
            ? `<span style="background: #25d366; color: #ffffff; font-size: 0.72rem; font-weight: 700; border-radius: 999px; min-width: 20px; height: 20px; padding: 0 6px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;">${unreadCount}</span>`
            : '';

        // Outgoing double-tick or incoming message preview
        const previewTick = lead.last_message && lead.last_message_sender !== 'customer'
            ? `<span style="color: #53bdeb; font-size: 0.78rem; margin-right: 3px;">✓✓</span>`
            : '';
        const msgText = escapeHtmlSafe(lead.last_message || '');
        
        // Check call status ('CALLED', 'NOT_TAKEN', 'NOT_CALLED')
        const callStatus = lead.call_status || (lead.called === true ? 'CALLED' : 'NOT_CALLED');
        const calledBadgeHtml = callStatus === 'CALLED'
            ? `<span style="background: rgba(0, 168, 132, 0.14); color: #00a884; font-size: 0.66rem; font-weight: 700; border-radius: 999px; padding: 1px 7px; white-space: nowrap;">✓ Called</span>`
            : (callStatus === 'NOT_TAKEN'
                ? `<span style="background: rgba(245, 158, 11, 0.16); color: #d97706; font-size: 0.66rem; font-weight: 700; border-radius: 999px; padding: 1px 7px; white-space: nowrap;">📵 Not Taken</span>`
                : `<span style="background: rgba(239, 68, 68, 0.14); color: #dc2626; font-size: 0.66rem; font-weight: 700; border-radius: 999px; padding: 1px 7px; white-space: nowrap;">Not Called</span>`);

        const dealWonBadgeHtml = isLeadDealWon(lead)
            ? `<span style="background: rgba(16, 185, 129, 0.16); color: #047857; border: 1px solid rgba(16, 185, 129, 0.35); font-size: 0.66rem; font-weight: 800; border-radius: 999px; padding: 1px 7px; white-space: nowrap;">🏆 Deal Won</span>`
            : '';

        card.innerHTML = `
            <div class="wa-avatar" style="background: ${avatar.color};">${avatar.initials}</div>
            <div style="flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px;">
                <div style="display: flex; justify-content: space-between; align-items: baseline; gap: 8px;">
                    <span class="lead-name" style="font-weight: ${unreadCount > 0 ? '700' : '600'}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                        ${escapeHtmlSafe(lead.customer_name || lead.phone_number || 'Unknown User')}
                    </span>
                    <span style="font-size: 0.72rem; color: ${unreadCount > 0 ? '#00a884' : 'var(--text-secondary)'}; font-weight: ${unreadCount > 0 ? '600' : '400'}; white-space: nowrap; flex-shrink: 0;">${timeStr}</span>
                </div>
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
                    <div style="font-size: 0.82rem; color: var(--text-secondary); font-weight: 400; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0;">
                        ${previewTick}${msgText}
                    </div>
                    ${unreadBadgeHtml}
                </div>
                <div style="display: flex; align-items: center; justify-content: flex-end; gap: 4px; flex-wrap: wrap; margin-top: 1px;">
                    ${dealWonBadgeHtml}
                    ${calledBadgeHtml}
                    ${formatLeadScoreBadge(lead)}
                </div>
            </div>
        `;
        listEl.appendChild(card);
    });

    const totalEl = document.getElementById('total-count');
    if (totalEl) totalEl.innerText = allLeadsCache.length;
    const highEl = document.getElementById('high-score-count');
    if (highEl) highEl.innerText = highScoreCount;
    
    // Update Inbox Unread Badge
    const inboxBadge = document.getElementById('unread-inbox-badge');
    if (inboxBadge) {
        if (totalInboxUnread > 0) {
            inboxBadge.style.display = 'block';
            inboxBadge.innerText = totalInboxUnread > 99 ? '99+' : totalInboxUnread;
        } else {
            inboxBadge.style.display = 'none';
        }
    }
    
    // Update Broadcasts Badge
    const badge = document.getElementById('unread-broadcasts-badge');
    if (badge) {
        if (broadcastCount > 0) {
            badge.style.display = 'block';
            badge.innerText = broadcastCount;
        } else {
            badge.style.display = 'none';
        }
    }
}

// Manages which main panel is active so panels always take 100% full width
function switchMainPanel(panelName) {
    const detailPanel = document.getElementById('detail-panel');
    const emptyState = document.getElementById('empty-state');
    const bulkPanel = document.getElementById('bulk-panel');
    const adsPanel = document.getElementById('ads-panel');
    const aiTrainingPanel = document.getElementById('ai-training-panel');
    const crmPanel = document.getElementById('crm-panel');

    const isMobile = window.innerWidth <= 768;

    if (detailPanel) detailPanel.style.setProperty('display', panelName === 'detail' ? 'flex' : 'none', 'important');
    // On mobile screens, emptyState is ALWAYS hidden (never displayed) so it never bleeds or overlaps
    if (emptyState) emptyState.style.setProperty('display', (!isMobile && panelName === 'empty') ? 'flex' : 'none', 'important');
    if (bulkPanel) bulkPanel.style.setProperty('display', panelName === 'bulk' ? 'flex' : 'none', 'important');
    if (adsPanel) adsPanel.style.setProperty('display', panelName === 'ads' ? 'flex' : 'none', 'important');
    if (aiTrainingPanel) aiTrainingPanel.style.setProperty('display', panelName === 'ai-training' ? 'flex' : 'none', 'important');
    if (crmPanel) crmPanel.style.setProperty('display', panelName === 'crm' ? 'flex' : 'none', 'important');

    // Toggle full-screen mode (hides left Chats sidebar completely when viewing CRM, Meta Ads, AI Training, or Bulk Send)
    const isFullScreenPanel = (panelName === 'crm' || panelName === 'ads' || panelName === 'ai-training' || panelName === 'bulk');
    document.body.classList.toggle('crm-full-view', isFullScreenPanel);

    // Toggle body class so mobile hides the top navbar when viewing a chat, bulk, ads, crm, or ai-training panel
    if (panelName === 'detail' || panelName === 'bulk' || panelName === 'ads' || panelName === 'ai-training' || panelName === 'crm') {
        document.body.classList.add('in-chat-view');
    } else {
        document.body.classList.remove('in-chat-view');
    }
    syncIosThemeColor(document.body.classList.contains('dark-mode'));
}

function renderConversationMessages(messages) {
    const chatWindow = document.getElementById('chat-window');
    if (!chatWindow) return;
    chatWindow.innerHTML = '';
    
    // Calculate current AI state
    const humanInterventions = messages.filter(msg => 
        msg.sender === 'admin' || (msg.sender === 'system' && (msg.message === 'AI_PAUSED' || msg.message === 'AI_RESUMED'))
    );
    
    isAiPaused = false;
    if (humanInterventions.length > 0) {
        const lastIntervention = humanInterventions[humanInterventions.length - 1];
        if (lastIntervention.message !== 'AI_RESUMED') {
            const timeDiff = new Date() - new Date(lastIntervention.timestamp);
            if (timeDiff < 10 * 60 * 1000) {
                isAiPaused = true;
            }
        }
    }
    updateToggleBtn();

    const activeLead = allLeadsCache.find(l => l.id === currentLeadId);
    if (activeLead && (activeLead.ad_id || activeLead.matched_campaign_id || activeLead.source === 'META_CTWA_AD')) {
        const adTitle = activeLead.matched_campaign_name || activeLead.ad_headline || 'Click-to-WhatsApp Meta Ad';
        const adBanner = document.createElement('div');
        adBanner.style.cssText = 'align-self: center; max-width: 90%; background: rgba(255,255,255,0.92); color: #334155; border: 1px solid #cbd5e1; border-radius: 10px; padding: 8px 12px; font-size: 0.74rem; text-align: center; box-shadow: 0 1px 3px rgba(0,0,0,0.06); margin-bottom: 4px;';
        adBanner.innerHTML = `<div style="font-weight: 700; color: #1e40af;">📣 Customer clicked Meta Ad: ${escapeHtmlSafe(adTitle)}</div>`
            + (activeLead.matched_welcome_message
                ? `<div style="margin-top: 3px; color: #047857;">💬 Welcome Message shown on WhatsApp: “${escapeHtmlSafe(activeLead.matched_welcome_message)}”</div>`
                : '');
        chatWindow.appendChild(adBanner);
    }
    
    let lastDateKey = '';
    let currentDayGroup = null;
    let lastCustomerMsgTs = 0;

    messages.forEach(msg => {
        if (msg.sender === 'customer' && msg.timestamp) {
            const cTs = new Date(msg.timestamp).getTime();
            if (Number.isFinite(cTs) && cTs > lastCustomerMsgTs) lastCustomerMsgTs = cTs;
        }
        // Group messages by calendar day so iPhone WhatsApp date pills stick smoothly at top while scrolling
        const msgTs = msg.timestamp || Date.now();
        const msgDateKey = getLocalDateKey(msgTs);
        if (!currentDayGroup || (msgDateKey && msgDateKey !== lastDateKey)) {
            lastDateKey = msgDateKey;
            currentDayGroup = document.createElement('div');
            currentDayGroup.className = 'wa-day-group';
            currentDayGroup.setAttribute('data-date-key', msgDateKey);
            currentDayGroup.innerHTML = `<div class="wa-date-divider"><span class="wa-date-pill">${formatWhatsAppChatDatePill(msgTs)}</span></div>`;
            chatWindow.appendChild(currentDayGroup);
        }

        const bubble = document.createElement('div');
        
        let bubbleClass = 'ai';
        if (msg.sender === 'customer') bubbleClass = 'customer';
        else if (msg.sender === 'admin') bubbleClass = 'admin';
        else if (msg.sender === 'system') bubbleClass = 'system';
        
        bubble.className = `bubble ${bubbleClass}`;
        
        let timeStr = "";
        if (msg.timestamp) {
           timeStr = formatWhatsAppTime(msg.timestamp);
        }
        
        // Add tick mark & live WhatsApp delivery status for admin/ai messages
        let tickHtml = "";
        let deliveryErrHtml = "";
        if (msg.sender === 'admin' || msg.sender === 'ai') {
            const ds = String(msg.delivery_status || '').toLowerCase();
            if (ds === 'failed') {
                tickHtml = `<span title="WhatsApp delivery failed">❌</span>`;
                if (msg.delivery_error) {
                    deliveryErrHtml = `<div style="font-size: 0.72rem; color: #dc2626; margin-top: 4px; font-weight: 600;">⚠️ ${escapeHtmlSafe(msg.delivery_error)}</div>`;
                }
            } else if (ds === 'read') {
                tickHtml = `<span style="color: #2563eb; font-weight: 700;" title="Read on WhatsApp">✓✓</span>`;
            } else if (ds === 'delivered') {
                tickHtml = `<span title="Delivered to WhatsApp">✓✓</span>`;
            } else {
                tickHtml = "<span>✅</span>";
            }
        }
        
        const deleteSvg = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" style="width: 14px; height: 14px; color: #ef4444;"><path stroke-linecap="round" stroke-linejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" /></svg>`;
        const deleteHtml = msg.id ? `<button onclick="deleteMessage('${msg.id}', this)" style="background:none; border:none; cursor:pointer; padding: 0; opacity: 1; margin-right: 4px; display: flex; align-items: center;" title="Delete message">${deleteSvg}</button>` : '';
        
        const timeHtml = `<div style="font-size: 0.7rem; text-align: right; margin-top: 4px; display: flex; justify-content: flex-end; align-items: center; gap: 4px;">
            ${deleteHtml}
            <span style="opacity: 0.6; display: flex; align-items: center; gap: 4px;">
                <span>${timeStr}</span>
                ${tickHtml}
            </span>
        </div>`;
        
        let contentHtml = "";
        if (msg.message && msg.message.startsWith('[Voice Message] ')) {
            const url = msg.message.replace('[Voice Message] ', '');
            contentHtml = `🎤 Voice Note<br><audio controls preload="metadata" src="${url}" style="margin-top:5px; width: 240px; max-width: 100%;"></audio>`;
        } else if (msg.message && msg.message.startsWith('[Audio] ')) {
            const url = msg.message.replace('[Audio] ', '');
            contentHtml = `👨‍💻 Admin: 🎤 Audio<br><audio controls preload="metadata" src="${url}" style="margin-top:5px; width: 240px; max-width: 100%;"></audio>`;
        } else if (msg.message && msg.message.startsWith('[Image] ')) {
            const rawImgPart = msg.message.replace('[Image] ', '');
            const [imgUrlPart, ...captionParts] = rawImgPart.split(' | Caption: ');
            const cleanUrl = (imgUrlPart || '').trim();
            const capText = captionParts.join(' | Caption: ').trim();
            const imgLabel = msg.sender === 'customer' ? '📷 Photo' : (msg.sender === 'ai' ? '🖼️ Photo' : '👨‍💻 Admin: 🖼️ Image');
            const capHtml = capText ? `<div style="margin-top:4px;font-size:0.84rem;">${capText.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</div>` : '';
            contentHtml = `${imgLabel}<br><img src="${cleanUrl}" style="margin-top:5px; max-width: 220px; border-radius: 6px;" />${capHtml}`;
        } else if (msg.message && msg.message.startsWith('[Video] ')) {
            const url = msg.message.replace('[Video] ', '');
            contentHtml = `👨‍💻 Admin: 🎥 Video<br><video controls src="${url}" style="margin-top:5px; max-width: 220px; border-radius: 6px;"></video>`;
        } else {
            const rawMsg = msg.message || '';
            const escapedText = rawMsg.replace(/</g, "&lt;").replace(/>/g, "&gt;");
            contentHtml = msg.sender === 'admin' ? `👨‍💻 Admin: ${escapedText}` : escapedText;
        }
        
        bubble.innerHTML = contentHtml + deliveryErrHtml + timeHtml;
        (currentDayGroup || chatWindow).appendChild(bubble);
    });

    const waWindowWarn = document.getElementById('wa-window-warning');
    if (waWindowWarn) {
        const isExpired = !lastCustomerMsgTs || ((Date.now() - lastCustomerMsgTs) > 24 * 60 * 60 * 1000);
        if (isExpired && messages.length > 0) {
            waWindowWarn.innerText = !lastCustomerMsgTs
                ? '⏰ Customer has not sent a WhatsApp message yet — Meta blocks free-form replies/voice until they message you.'
                : '⏰ Last customer message was over 24 hours ago — Meta blocks free-form text/voice until the customer replies on WhatsApp.';
            waWindowWarn.style.display = 'block';
        } else {
            waWindowWarn.style.display = 'none';
            waWindowWarn.innerText = '';
        }
    }
    
    chatWindow.scrollTop = chatWindow.scrollHeight;
}

async function loadLeadDetail(lead) {
    currentLeadId = lead.id;
    lastKnownMessagesCount = 0;
    
    // Clear unread count locally and inform server
    if (lead.unread_count > 0) {
        lead.unread_count = 0;
        fetch(`/api/admin/leads/${lead.id}/read`, { method: 'POST' }).catch(() => {});
    }
    
    renderLeads(); // update active card highlight and badge counts
    switchMainPanel('detail');
    
    // Populate header details + WhatsApp circular avatar
    document.getElementById('detail-name').innerText = lead.customer_name || 'Unknown User';
    const detailPhoneEl = document.getElementById('detail-phone');
    if (detailPhoneEl) {
        detailPhoneEl.innerText = formatDisplayPhone(lead.phone_number);
        detailPhoneEl.setAttribute('data-phone', lead.phone_number || '');
    }
    const detailAvatarEl = document.getElementById('detail-avatar');
    if (detailAvatarEl) {
        const av = getWhatsAppAvatar(lead.customer_name, lead.phone_number);
        detailAvatarEl.innerText = av.initials;
        detailAvatarEl.style.background = av.color;
    }
    const callStatus = lead.call_status || (lead.called === true ? 'CALLED' : 'NOT_CALLED');
    const isLeadCalled = callStatus === 'CALLED';
    document.getElementById('detail-badges').innerHTML = formatDetailHeaderBadges(lead);
    
    // Update menu text & icon for called status
    updateMenuCalledState(isLeadCalled);
    syncChatAiProfileSelector(lead);
    
    // Populate drawer details
    document.getElementById('drawer-name').innerText = lead.customer_name || 'Unknown User';
    const drawerPhoneEl = document.getElementById('drawer-phone');
    if (drawerPhoneEl) {
        drawerPhoneEl.innerText = formatDisplayPhone(lead.phone_number);
        drawerPhoneEl.setAttribute('data-phone', lead.phone_number || '');
    }
    const drawerCallBtn = document.getElementById('drawer-call-btn');
    if (drawerCallBtn) {
        const dialable = formatDialablePhone(lead.phone_number);
        drawerCallBtn.href = dialable ? `tel:${dialable}` : '#';
    }
    document.getElementById('drawer-service').innerText = lead.service_required || '-';
    document.getElementById('drawer-timeline').innerText = lead.timeline || '-';
    document.getElementById('drawer-budget').innerText = lead.budget || '-';
    const leadScoreMeta = getScoreMeta(getLeadScore(lead));
    document.getElementById('drawer-score').innerText = `${leadScoreMeta.score}/100 (${leadScoreMeta.fullLabel})`;
    document.getElementById('drawer-requirements').innerText = lead.requirements || 'No specific requirements extracted yet.';

    // Fetch conversation
    try {
        const response = await fetch(`/api/admin/leads/${lead.id}/conversations`);
        let messages = await response.json();
        messages.sort((a, b) => new Date(a.timestamp || 0) - new Date(b.timestamp || 0));
        lastKnownMessagesCount = messages.length;
        renderConversationMessages(messages);
    } catch (error) {
        console.error('Error fetching conversations:', error);
    }
}

function updateToggleBtn() {
    const btn = document.getElementById('ai-toggle-btn');
    const hint = document.getElementById('ai-status-hint');
    if (!btn) return;
    if (isAiPaused) {
        btn.innerHTML = "▶️ Resume AI";
        btn.classList.add('paused');
        if (hint) {
            hint.innerText = "⏸ Bot paused (Human active)";
            hint.style.color = "#f59e0b";
        }
    } else {
        btn.innerHTML = "⏸ Pause AI (10m)";
        btn.classList.remove('paused');
        if (hint) {
            hint.innerText = "⚡ Bot active (Auto-replying)";
            hint.style.color = "#10b981";
        }
    }
}

async function populateCampaignAiProfiles(selectedId = '') {
    const sel = document.getElementById('camp-ai-profile-id');
    if (!sel) return;
    if (!Array.isArray(aiProfilesCache) || aiProfilesCache.length === 0) {
        try {
            const res = await fetch('/api/admin/ai-profiles');
            const data = await res.json();
            if (data.success && Array.isArray(data.profiles)) {
                aiProfilesCache = data.profiles;
                currentActiveAiProfileId = data.activeProfileId || null;
            }
        } catch (e) {}
    }
    const prevVal = selectedId || sel.value || '';
    sel.innerHTML = `<option value="">Auto / Global Active Profile</option>`;
    (aiProfilesCache || []).forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.innerText = `🤖 ${p.name}${p.businessName ? ` (${p.businessName})` : ''}`;
        sel.appendChild(opt);
    });
    if (prevVal) sel.value = prevVal;
}

async function syncChatAiProfileSelector(lead) {
    const sel = document.getElementById('chat-lead-ai-profile');
    const badge = document.getElementById('chat-lead-ai-badge');
    const topBar = document.getElementById('action-top-bar');
    if (!sel || !lead) return;

    const isFromAd = Boolean(lead.ad_id || lead.matched_campaign_id || lead.source === 'META_CTWA_AD');

    // Keep the static badge hidden; the compact pill dropdown handles both Ad & non-Ad leads cleanly
    if (badge) {
        badge.style.display = 'none';
        badge.title = '';
    }

    if (!Array.isArray(aiProfilesCache) || aiProfilesCache.length === 0) {
        try {
            const res = await fetch('/api/admin/ai-profiles');
            const data = await res.json();
            if (data.success && Array.isArray(data.profiles)) {
                aiProfilesCache = data.profiles;
                currentActiveAiProfileId = data.activeProfileId || null;
            }
        } catch (e) {}
    }

    const prefix = isFromAd ? '📣 ' : '🤖 ';
    const defaultLabel = isFromAd
        ? `📣 Ad Default${lead.matched_campaign_name ? ' · ' + lead.matched_campaign_name : ''}`
        : '🤖 Auto-Detect Training';

    sel.innerHTML = `<option value="">${escapeHtmlSafe(defaultLabel)}</option>`;
    (aiProfilesCache || []).forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.innerText = isFromAd
            ? `${prefix}Ad · ${p.name}`
            : `🤖 ${p.name}`;
        sel.appendChild(opt);
    });

    const currentId = lead.ai_profile_auto_discover ? '' : (lead.ai_profile_id || '');
    sel.value = currentId;
    if (currentId && sel.value !== currentId && lead.ai_profile_name) {
        const fallbackOpt = document.createElement('option');
        fallbackOpt.value = currentId;
        fallbackOpt.innerText = `${prefix}${isFromAd ? 'Ad · ' : ''}${lead.ai_profile_name}`;
        sel.appendChild(fallbackOpt);
        sel.value = currentId;
    }

    sel.classList.toggle('is-ad-lead', isFromAd);
    sel.classList.toggle('is-manual-override', Boolean(lead.ai_profile_manual));
    sel.style.display = 'inline-block';
    const selectedText = sel.options[sel.selectedIndex]?.text || defaultLabel;
    sel.title = isFromAd
        ? `${selectedText} (Tap to manually switch AI training${lead.ai_profile_manual ? ' — manual override active' : ''})`
        : `${selectedText} (AI training profile for this chat)`;
    if (topBar) topBar.classList.add('has-meta-pill');
}

async function changeCurrentLeadAiProfile(profileId) {
    if (!currentLeadId) return;
    const sel = document.getElementById('chat-lead-ai-profile');
    if (sel) sel.disabled = true;
    try {
        const res = await fetch(`/api/admin/leads/${encodeURIComponent(currentLeadId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ai_profile_id: profileId || null })
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to update AI profile');
        if (data.lead) {
            const idx = allLeadsCache.findIndex(l => l.id === currentLeadId);
            if (idx >= 0) {
                allLeadsCache[idx] = { ...allLeadsCache[idx], ...data.lead };
                await syncChatAiProfileSelector(allLeadsCache[idx]);
            }
        }
    } catch (err) {
        alert('Could not switch AI training profile for this chat: ' + err.message);
        const existing = allLeadsCache.find(l => l.id === currentLeadId);
        if (existing) await syncChatAiProfileSelector(existing);
    } finally {
        if (sel) sel.disabled = false;
    }
}
window.changeCurrentLeadAiProfile = changeCurrentLeadAiProfile;

async function toggleAi() {
    if (!currentLeadId) return;
    const btn = document.getElementById('ai-toggle-btn');
    btn.disabled = true;
    
    try {
        if (isAiPaused) {
            btn.innerText = "Resuming...";
            await fetch(`/api/admin/leads/${currentLeadId}/resume`, { method: 'POST' });
        } else {
            btn.innerText = "Pausing...";
            await fetch(`/api/admin/leads/${currentLeadId}/takeover`, { method: 'POST' });
        }
        
        fetchLeads(); 
        const detailPhoneEl = document.getElementById('detail-phone');
        const cachedLead = allLeadsCache.find(l => l.id === currentLeadId);
        const lead = cachedLead || {
            id: currentLeadId,
            phone_number: (detailPhoneEl && (detailPhoneEl.getAttribute('data-phone') || detailPhoneEl.innerText)) || ''
        };
        loadLeadDetail(lead);
    } catch (err) {
        console.error(err);
        alert('Error toggling AI state');
    } finally {
        btn.disabled = false;
    }
}

function goBack() {
    currentLeadId = null;
    const detailPanel = document.getElementById('detail-panel');
    if (detailPanel) {
        detailPanel.style.transform = '';
        detailPanel.style.transition = '';
    }
    switchMainPanel('empty');
    const contactPanel = document.getElementById('contact-info-panel');
    if (contactPanel) contactPanel.style.display = 'none';
}

// --- WhatsApp iOS Native Left-Edge Swipe to Go Back Gesture ---
(function initIosSwipeToGoBack() {
    let startX = 0;
    let startY = 0;
    let currentX = 0;
    let isSwiping = false;
    let isHorizontalGesture = null;

    // Generous threshold so it easily catches edge swipes on iPhone / Android
    const EDGE_THRESHOLD = 70; // within 70px of left edge
    const MIN_DISMISS_DISTANCE = 70; // drag at least 70px to trigger back

    window.addEventListener('touchstart', (e) => {
        // STRICT CHECK: ONLY active when specifically inside a chat conversation!
        const detailPanel = document.getElementById('detail-panel');
        const isDetailVisible = detailPanel && detailPanel.style.display === 'flex' && document.body.classList.contains('in-chat-view');
        
        // If not in a chat (e.g. on Recent Leads list), block browser history navigation from edge swipe!
        if (!isDetailVisible || !currentLeadId) {
            isSwiping = false;
            // Prevent Safari/Chrome edge swipe from navigating back off the site
            if (e.touches && e.touches[0] && e.touches[0].clientX <= 30) {
                e.preventDefault();
            }
            return;
        }
        if (!e.touches || e.touches.length !== 1) return;

        const touch = e.touches[0];
        if (touch.clientX <= EDGE_THRESHOLD) {
            startX = touch.clientX;
            startY = touch.clientY;
            currentX = startX;
            isSwiping = true;
            isHorizontalGesture = null;
        }
    }, { passive: false, capture: true });

    window.addEventListener('touchmove', (e) => {
        if (!isSwiping || !e.touches || e.touches.length !== 1) return;

        const touch = e.touches[0];
        const deltaX = touch.clientX - startX;
        const deltaY = touch.clientY - startY;

        // Determine if horizontal on the first 5px of movement
        if (isHorizontalGesture === null) {
            if (Math.abs(deltaX) > 5 || Math.abs(deltaY) > 5) {
                isHorizontalGesture = Math.abs(deltaX) > Math.abs(deltaY) && deltaX > 0;
                if (!isHorizontalGesture) {
                    isSwiping = false;
                    return;
                }
            } else {
                return;
            }
        }

        if (!isHorizontalGesture) return;

        currentX = touch.clientX;
        const detailPanel = document.getElementById('detail-panel');
        if (detailPanel && deltaX > 0) {
            detailPanel.style.transition = 'none';
            detailPanel.style.transform = `translateX(${deltaX}px)`;
            detailPanel.style.boxShadow = '-5px 0 25px rgba(0,0,0,0.3)';
        }
    }, { passive: true, capture: true });

    const handleTouchEnd = () => {
        if (!isSwiping) return;
        isSwiping = false;

        const detailPanel = document.getElementById('detail-panel');
        if (!detailPanel) return;

        const deltaX = currentX - startX;
        if (isHorizontalGesture && deltaX >= MIN_DISMISS_DISTANCE) {
            // Animate out to the right and return to inbox list
            detailPanel.style.transition = 'transform 0.22s cubic-bezier(0.2, 0.9, 0.3, 1)';
            detailPanel.style.transform = 'translateX(100%)';
            setTimeout(() => {
                detailPanel.style.transform = '';
                detailPanel.style.transition = '';
                detailPanel.style.boxShadow = '';
                goBack();
            }, 220);
        } else {
            // Animate back to original position
            detailPanel.style.transition = 'transform 0.18s ease-out';
            detailPanel.style.transform = 'translateX(0)';
            setTimeout(() => {
                detailPanel.style.transform = '';
                detailPanel.style.transition = '';
                detailPanel.style.boxShadow = '';
            }, 180);
        }

        isHorizontalGesture = null;
    };

    window.addEventListener('touchend', handleTouchEnd, { passive: true, capture: true });
    window.addEventListener('touchcancel', handleTouchEnd, { passive: true, capture: true });
})();

function toggleContactInfo() {
    const panel = document.getElementById('contact-info-panel');
    if (panel.style.display === 'none' || panel.style.display === '') {
        panel.style.display = 'flex';
    } else {
        panel.style.display = 'none';
    }
}

// --- Three Dots Menu & Profile / Call Actions ---
function toggleThreeDotMenu(event) {
    if (event) event.stopPropagation();
    const dropdown = document.getElementById('three-dot-dropdown');
    if (!dropdown) return;
    dropdown.style.display = dropdown.style.display === 'block' ? 'none' : 'block';
}

// Close three dot dropdown when clicking anywhere outside
document.addEventListener('click', (e) => {
    const dropdown = document.getElementById('three-dot-dropdown');
    const btn = document.getElementById('three-dot-menu-btn');
    if (dropdown && dropdown.style.display === 'block') {
        if (!dropdown.contains(e.target) && (!btn || !btn.contains(e.target))) {
            dropdown.style.display = 'none';
        }
    }
});

function openContactProfileModal() {
    const dropdown = document.getElementById('three-dot-dropdown');
    if (dropdown) dropdown.style.display = 'none';
    toggleContactInfo();
}

function updateMenuCalledState(isCalled) {
    const iconEl = document.getElementById('menu-called-icon');
    const textEl = document.getElementById('menu-called-text');
    if (!iconEl || !textEl) return;
    if (isCalled) {
        iconEl.innerText = '🔄';
        textEl.innerText = 'Unmark as Called';
    } else {
        iconEl.innerText = '✅';
        textEl.innerText = 'Mark as Called';
    }
}

async function toggleCurrentLeadCalled() {
    if (!currentLeadId) return;
    const dropdown = document.getElementById('three-dot-dropdown');
    if (dropdown) dropdown.style.display = 'none';

    const currentLead = allLeadsCache.find(l => l.id === currentLeadId);
    const targetState = !(currentLead && currentLead.called === true);

    try {
        const response = await fetch(`/api/admin/leads/${currentLeadId}/called`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ called: targetState })
        });
        const resData = await response.json();
        if (resData.success) {
            if (currentLead) {
                currentLead.called = resData.called;
                currentLead.call_status = resData.call_status || (resData.called ? 'CALLED' : 'NOT_CALLED');
                currentLead.called_at = resData.called ? new Date().toISOString() : null;
            }
            renderLeads();
            renderCrmPanel();
            const calledHeaderBadge = resData.called 
                ? `<span style="background: #10b981; color: white; font-size: 0.75rem; font-weight: 700; border-radius: 4px; padding: 2px 7px; display: inline-flex; align-items: center; gap: 3px;">📞 CALLED</span>` 
                : `<span style="background: #ef4444; color: white; font-size: 0.75rem; font-weight: 700; border-radius: 4px; padding: 2px 7px; display: inline-flex; align-items: center; gap: 3px;">NOT CALLED</span>`;
            document.getElementById('detail-badges').innerHTML = `${calledHeaderBadge} ${formatLeadScoreBadge(currentLead)}`;
            updateMenuCalledState(resData.called);
        }
    } catch (e) {
        console.error('Failed to toggle called status:', e);
        alert('Error updating called status.');
    }
}

function callCustomerDirect() {
    const dropdown = document.getElementById('three-dot-dropdown');
    if (dropdown) dropdown.style.display = 'none';
    const currentLead = currentLeadId ? allLeadsCache.find(l => l.id === currentLeadId) : null;
    const phoneEl = document.getElementById('detail-phone');
    const rawPhone = (currentLead && currentLead.phone_number)
        || (phoneEl && (phoneEl.getAttribute('data-phone') || phoneEl.innerText))
        || '';
    const dialable = formatDialablePhone(rawPhone);
    if (dialable) {
        if (currentLeadId && typeof trackOutgoingCall === 'function') {
            trackOutgoingCall(currentLeadId);
        }
        window.location.href = `tel:${dialable}`;
    } else {
        alert('Phone number not available to call.');
    }
}

function handleDrawerCallClick() {
    if (currentLeadId && typeof trackOutgoingCall === 'function') {
        trackOutgoingCall(currentLeadId);
    }
}

function copyDrawerPhone(event) {
    if (event) event.stopPropagation();
    const phoneEl = document.getElementById('drawer-phone');
    if (!phoneEl) return;
    const phone = phoneEl.innerText || phoneEl.getAttribute('data-phone') || '';
    if (!phone) return;

    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(phone).then(showToast).catch(() => fallbackCopy(phone));
    } else {
        fallbackCopy(phone);
    }

    function showToast() {
        const toast = document.getElementById('copy-toast');
        if (toast) {
            toast.style.display = 'block';
            setTimeout(() => { toast.style.display = 'none'; }, 2000);
        }
    }

    function fallbackCopy(text) {
        const temp = document.createElement('textarea');
        temp.value = text;
        document.body.appendChild(temp);
        temp.select();
        try {
            document.execCommand('copy');
            showToast();
        } catch (e) {
            console.error('Copy failed:', e);
        }
        document.body.removeChild(temp);
    }
}

window.toggleThreeDotMenu = toggleThreeDotMenu;
window.openContactProfileModal = openContactProfileModal;
window.callCustomerDirect = callCustomerDirect;
window.copyDrawerPhone = copyDrawerPhone;
window.toggleCurrentLeadCalled = toggleCurrentLeadCalled;

async function clearCurrentChat() {
    if (!currentLeadId) return;
    if (!confirm("Are you sure you want to clear this entire conversation? This cannot be undone.")) return;
    
    try {
        const response = await fetch(`/api/admin/leads/${currentLeadId}/conversations`, {
            method: 'DELETE'
        });
        if (response.ok) {
            document.getElementById('chat-window').innerHTML = '';
            toggleContactInfo(); // close drawer
        } else {
            alert('Failed to clear chat.');
        }
    } catch (err) {
        console.error(err);
        alert('Error clearing chat.');
    }
}

let currentDeleteMsgId = null;
let currentDeleteBtnElement = null;

function deleteMessage(msgId, btnElement) {
    currentDeleteMsgId = msgId;
    currentDeleteBtnElement = btnElement;
    document.getElementById('delete-modal').style.display = 'flex';
    
    document.getElementById('btn-delete-everyone').onclick = () => confirmDeleteMessage(true);
    document.getElementById('btn-delete-me').onclick = () => confirmDeleteMessage(false);
}

async function confirmDeleteMessage(forEveryone) {
    document.getElementById('delete-modal').style.display = 'none';
    if (!currentDeleteMsgId) return;
    
    try {
        const query = forEveryone ? '?recall=true' : '';
        const response = await fetch(`/api/admin/conversations/${currentDeleteMsgId}${query}`, { method: 'DELETE' });
        if (response.ok) {
            const bubble = currentDeleteBtnElement.closest('.bubble');
            if (bubble) bubble.remove();
        } else {
            alert('Failed to delete message.');
        }
    } catch (err) {
        console.error(err);
        alert('Error deleting message.');
    }
    
    currentDeleteMsgId = null;
    currentDeleteBtnElement = null;
}

// Bulk Send Feature
function toggleBulkPanel() {
    const bulkPanel = document.getElementById('bulk-panel');
    if (bulkPanel && bulkPanel.style.display === 'flex') {
        hideBulkPanel();
    } else {
        showBulkPanel();
    }
}

function showBulkPanel() {
    switchMainPanel('bulk');
}

function hideBulkPanel() {
    if (currentLeadId) {
        switchMainPanel('detail');
    } else {
        switchMainPanel('empty');
    }
}

async function sendBulkBroadcast() {
    const templateName = document.getElementById('bulk-template').value.trim();
    const language = document.getElementById('bulk-language').value.trim() || 'en';
    const imageUrl = document.getElementById('bulk-image-url')?.value.trim();
    const imageFile = document.getElementById('bulk-image-file')?.files[0];
    const variables = document.getElementById('bulk-variables')?.value.trim();
    const messageText = document.getElementById('bulk-message-text')?.value.trim();
    const numbersRaw = document.getElementById('bulk-numbers').value;
    
    if (!templateName) return alert("Please enter the template name.");
    if (!numbersRaw) return alert("Please enter at least one phone number.");

    const numbers = numbersRaw.split('\n')
        .map(n => n.replace(/\D/g, ''))
        .filter(n => n.length >= 10);
        
    if (numbers.length === 0) return alert("No valid phone numbers found.");

    const btn = document.getElementById('bulk-send-btn');
    const statusDiv = document.getElementById('bulk-status');
    btn.disabled = true;
    btn.innerText = "Sending... Please wait.";
    statusDiv.style.display = 'none';
    
    try {
        const formData = new FormData();
        formData.append('templateName', templateName);
        formData.append('language', language);
        formData.append('numbersRaw', JSON.stringify(numbers));
        if (imageUrl) formData.append('imageUrl', imageUrl);
        if (imageFile) formData.append('imageFile', imageFile);
        if (variables) formData.append('variables', variables);
        if (messageText) formData.append('messageText', messageText);

        const res = await fetch('/api/admin/bulk-send', {
            method: 'POST',
            body: formData
        });
        const data = await res.json();
        
        statusDiv.style.display = 'block';
        if (data.success && data.successCount > 0) {
            statusDiv.innerHTML = `✅ Successfully sent to <b>${data.successCount}</b> numbers.`;
            if (data.failCount > 0) {
                statusDiv.innerHTML += `<br>❌ Failed: <b>${data.failCount}</b>. Reason: ${data.lastError}`;
            }
            statusDiv.style.backgroundColor = '#d1fae5';
            statusDiv.style.color = '#065f46';
        } else if (data.success && data.failCount > 0) {
            statusDiv.innerHTML = `❌ Failed to send to <b>${data.failCount}</b> numbers.<br>Reason from Meta: <b>${data.lastError}</b>`;
            statusDiv.style.backgroundColor = '#fee2e2';
            statusDiv.style.color = '#991b1b';
        } else {
            statusDiv.innerHTML = `❌ Error: ${data.error}`;
            statusDiv.style.backgroundColor = '#fee2e2';
            statusDiv.style.color = '#991b1b';
        }
    } catch (err) {
        statusDiv.style.display = 'block';
        statusDiv.innerHTML = `❌ Error sending broadcast.`;
        statusDiv.style.backgroundColor = '#fee2e2';
        statusDiv.style.color = '#991b1b';
    } finally {
        btn.disabled = false;
        btn.innerText = "🚀 Send Broadcast";
    }
}

async function sendAdminReply() {
    if (!currentLeadId) return;
    const input = document.getElementById('admin-reply-input');
    const text = input.value.trim();
    if (!text) return;

    // Optimistic UI Update: Instantly show the message on the screen
    input.value = '';
    
    const chatWindow = document.getElementById('chat-window');
    const bubble = document.createElement('div');
    bubble.className = `bubble admin`;
    
    const timeStr = formatWhatsAppTime(Date.now());
    const tempId = 'tick-' + Date.now();
    const timeHtml = `<div style="font-size: 0.7rem; opacity: 0.6; text-align: right; margin-top: 4px; display: flex; justify-content: flex-end; align-items: center; gap: 4px;">
        <span>${timeStr}</span>
        <span id="${tempId}">🕓</span>
    </div>`;
    const escapedText = text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    
    bubble.innerHTML = `👨‍💻 Admin: ${escapedText}` + timeHtml;
    const targetGroup = appendTodayDividerIfNeeded(chatWindow);
    targetGroup.appendChild(bubble);
    chatWindow.scrollTop = chatWindow.scrollHeight;
    
    try {
        const response = await fetch(`/api/admin/leads/${currentLeadId}/message`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text })
        });
        
        const tickSpan = document.getElementById(tempId);
        if (response.ok) {
            const data = await response.json();
            if (data.sentToWhatsApp === false) {
                if (tickSpan) tickSpan.innerText = '❌';
                const errNotice = document.createElement('div');
                errNotice.style.cssText = 'font-size: 0.72rem; color: #dc2626; margin-top: 4px; font-weight: 600;';
                errNotice.innerText = `⚠️ ${data.error || 'Not delivered to WhatsApp'}`;
                bubble.insertBefore(errNotice, tickSpan.parentNode);
                alert('Saved in chat, but WhatsApp delivery failed: ' + (data.error || 'Unknown error'));
            } else if (tickSpan) {
                tickSpan.innerText = '✅';
            }
            
            // Add delete button dynamically if we got the ID
            if (data.id && tickSpan) {
                const deleteSvg = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" style="width: 14px; height: 14px; color: #ef4444;"><path stroke-linecap="round" stroke-linejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" /></svg>`;
                const deleteBtn = document.createElement('button');
                deleteBtn.innerHTML = deleteSvg;
                deleteBtn.title = "Delete message";
                deleteBtn.style = "background:none; border:none; cursor:pointer; padding: 0; opacity: 1; margin-right: 4px; display: flex; align-items: center;";
                deleteBtn.onclick = function() { deleteMessage(data.id, this); };
                tickSpan.parentNode.insertBefore(deleteBtn, tickSpan.previousSibling);
            }
            
            // Automatically pause AI locally since admin sent a message
            if (!isAiPaused) {
                isAiPaused = true;
                updateToggleBtn();

    const activeLead = allLeadsCache.find(l => l.id === currentLeadId);
    if (activeLead && (activeLead.ad_id || activeLead.matched_campaign_id || activeLead.source === 'META_CTWA_AD')) {
        const adTitle = activeLead.matched_campaign_name || activeLead.ad_headline || 'Click-to-WhatsApp Meta Ad';
        const adBanner = document.createElement('div');
        adBanner.style.cssText = 'align-self: center; max-width: 90%; background: rgba(255,255,255,0.92); color: #334155; border: 1px solid #cbd5e1; border-radius: 10px; padding: 8px 12px; font-size: 0.74rem; text-align: center; box-shadow: 0 1px 3px rgba(0,0,0,0.06); margin-bottom: 4px;';
        adBanner.innerHTML = `<div style="font-weight: 700; color: #1e40af;">📣 Customer clicked Meta Ad: ${escapeHtmlSafe(adTitle)}</div>`
            + (activeLead.matched_welcome_message
                ? `<div style="margin-top: 3px; color: #047857;">💬 Welcome Message shown on WhatsApp: “${escapeHtmlSafe(activeLead.matched_welcome_message)}”</div>`
                : '');
        chatWindow.appendChild(adBanner);
    }
            }
        } else {
            if (tickSpan) tickSpan.innerText = '❌';
            alert('Failed to send message to WhatsApp');
        }
    } catch (err) {
        console.error(err);
        const tickSpan = document.getElementById(tempId);
        if (tickSpan) tickSpan.innerText = '❌';
        alert('Error sending message');
    }
    
    input.focus();
}

let mediaRecorder;
let audioChunks = [];
let isRecording = false;
let voiceRecTimerInterval = null;
let voiceRecSeconds = 0;
let pendingVoiceFile = null;
let pendingVoiceUrl = null;
let voiceCancelRequested = false;
let voiceAudioContext = null;
let voiceMediaStream = null;
let voiceMediaSource = null;
let voiceScriptProcessor = null;
let voiceZeroGain = null;
let voicePcmChunks = [];
let voiceUsingPcm = false;

function formatRecTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
}

function downsampleFloat32Buffer(chunks, inputRate, targetRate = 16000) {
    let totalLen = 0;
    for (const c of chunks) totalLen += c.length;
    if (totalLen === 0) return new Float32Array(0);

    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
    }

    if (!inputRate || inputRate <= targetRate) {
        return merged;
    }

    const ratio = inputRate / targetRate;
    const outLen = Math.max(1, Math.floor(merged.length / ratio));
    const result = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
        const start = Math.floor(i * ratio);
        const end = Math.min(merged.length, Math.floor((i + 1) * ratio));
        let sum = 0;
        let count = 0;
        for (let j = start; j < end; j++) {
            sum += merged[j];
            count++;
        }
        result[i] = count > 0 ? (sum / count) : merged[start];
    }
    return result;
}

function encodeWavFromFloat32(samples, sampleRate = 16000) {
    const numSamples = samples.length;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);

    const writeStr = (pos, str) => {
        for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // Mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, numSamples * 2, true);

    let bytePos = 44;
    for (let i = 0; i < numSamples; i++) {
        const clamped = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(bytePos, clamped < 0 ? clamped * 0x8000 : clamped * 0x7FFF, true);
        bytePos += 2;
    }

    return new Blob([buffer], { type: 'audio/wav' });
}

function cleanupVoiceCaptureNodes() {
    try { if (voiceScriptProcessor) voiceScriptProcessor.disconnect(); } catch (e) {}
    try { if (voiceMediaSource) voiceMediaSource.disconnect(); } catch (e) {}
    try { if (voiceZeroGain) voiceZeroGain.disconnect(); } catch (e) {}
    if (voiceAudioContext) {
        try { voiceAudioContext.close(); } catch (e) {}
    }
    if (voiceMediaStream) {
        try { voiceMediaStream.getTracks().forEach(track => track.stop()); } catch (e) {}
    }
    voiceScriptProcessor = null;
    voiceMediaSource = null;
    voiceZeroGain = null;
    voiceAudioContext = null;
    voiceMediaStream = null;
}

async function toggleVoiceRecording() {
    if (isRecording) {
        stopAndPreviewRecording();
    } else {
        await startRecording();
    }
}

async function startRecording() {
    if (!currentLeadId || isRecording) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    let preCreatedCtx = null;
    if (AudioCtx) {
        try {
            // Create & resume synchronously inside the user tap gesture so iOS Safari permits audio capture
            preCreatedCtx = new AudioCtx();
            if (preCreatedCtx.state === 'suspended') {
                preCreatedCtx.resume().catch(() => {});
            }
        } catch (e) {
            preCreatedCtx = null;
        }
    }

    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        voiceMediaStream = stream;
        audioChunks = [];
        voicePcmChunks = [];
        voiceCancelRequested = false;
        pendingVoiceFile = null;
        voiceUsingPcm = false;

        if (preCreatedCtx && typeof preCreatedCtx.createScriptProcessor === 'function') {
            voiceAudioContext = preCreatedCtx;
            if (voiceAudioContext.state === 'suspended') {
                await voiceAudioContext.resume().catch(() => {});
            }
            voiceMediaSource = voiceAudioContext.createMediaStreamSource(stream);
            voiceScriptProcessor = voiceAudioContext.createScriptProcessor(4096, 1, 1);
            voiceZeroGain = voiceAudioContext.createGain();
            voiceZeroGain.gain.value = 0;

            voiceScriptProcessor.onaudioprocess = (event) => {
                if (!isRecording) return;
                const inputData = event.inputBuffer.getChannelData(0);
                if (inputData && inputData.length > 0) {
                    voicePcmChunks.push(new Float32Array(inputData));
                }
            };

            voiceMediaSource.connect(voiceScriptProcessor);
            voiceScriptProcessor.connect(voiceZeroGain);
            voiceZeroGain.connect(voiceAudioContext.destination);
            voiceUsingPcm = true;
        } else {
            if (preCreatedCtx) {
                try { preCreatedCtx.close(); } catch (e) {}
            }
            mediaRecorder = new MediaRecorder(stream);
            mediaRecorder.ondataavailable = (event) => {
                if (event.data.size > 0) audioChunks.push(event.data);
            };
            mediaRecorder.onstop = () => {
                clearInterval(voiceRecTimerInterval);
                cleanupVoiceCaptureNodes();
                if (voiceCancelRequested) {
                    voiceCancelRequested = false;
                    return;
                }
                const detectedMime = mediaRecorder.mimeType || (audioChunks[0] && audioChunks[0].type) || 'audio/webm';
                const ext = detectedMime.includes('mp4') ? 'm4a' : (detectedMime.includes('ogg') ? 'ogg' : 'webm');
                const audioBlob = new Blob(audioChunks, { type: detectedMime });
                pendingVoiceFile = new File([audioBlob], `voice-note-${Date.now()}.${ext}`, { type: detectedMime });
                showVoicePreviewBlob(audioBlob);
            };
            mediaRecorder.start(250);
        }

        isRecording = true;
        voiceRecSeconds = 0;

        const bar = document.getElementById('voice-recorder-bar');
        const liveBox = document.getElementById('voice-rec-live');
        const previewBox = document.getElementById('voice-rec-preview');
        const timerEl = document.getElementById('voice-rec-timer');
        if (timerEl) timerEl.innerText = '0:00';
        if (liveBox) liveBox.style.display = 'flex';
        if (previewBox) previewBox.style.display = 'none';
        if (bar) bar.style.display = 'flex';

        document.getElementById('voice-record-btn')?.classList.add('recording');

        clearInterval(voiceRecTimerInterval);
        voiceRecTimerInterval = setInterval(() => {
            voiceRecSeconds++;
            if (timerEl) timerEl.innerText = formatRecTime(voiceRecSeconds);
        }, 1000);
    } catch (err) {
        if (preCreatedCtx) {
            try { preCreatedCtx.close(); } catch (e) {}
        }
        cleanupVoiceCaptureNodes();
        console.error('Microphone access denied or error:', err);
        alert('Could not access microphone.');
    }
}

function showVoicePreviewBlob(audioBlob) {
    if (pendingVoiceUrl) URL.revokeObjectURL(pendingVoiceUrl);
    pendingVoiceUrl = URL.createObjectURL(audioBlob);

    const player = document.getElementById('voice-preview-player');
    const liveBox = document.getElementById('voice-rec-live');
    const previewBox = document.getElementById('voice-rec-preview');
    if (player) {
        player.src = pendingVoiceUrl;
        player.load();
    }
    if (liveBox) liveBox.style.display = 'none';
    if (previewBox) previewBox.style.display = 'flex';
}

function stopAndPreviewRecording() {
    if (!isRecording) return;
    clearInterval(voiceRecTimerInterval);
    isRecording = false;
    document.getElementById('voice-record-btn')?.classList.remove('recording');

    if (voiceUsingPcm) {
        const inputRate = voiceAudioContext?.sampleRate || 48000;
        const capturedChunks = voicePcmChunks;
        voicePcmChunks = [];
        cleanupVoiceCaptureNodes();

        if (capturedChunks.length === 0) {
            const bar = document.getElementById('voice-recorder-bar');
            if (bar) bar.style.display = 'none';
            alert('No microphone audio was captured. Please check mic permission and try again.');
            return;
        }

        const targetRate = inputRate > 16000 ? 16000 : inputRate;
        const downsampled = downsampleFloat32Buffer(capturedChunks, inputRate, targetRate);
        const wavBlob = encodeWavFromFloat32(downsampled, targetRate);
        pendingVoiceFile = new File([wavBlob], `voice-note-${Date.now()}.wav`, { type: 'audio/wav' });
        showVoicePreviewBlob(wavBlob);
    } else if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        mediaRecorder.stop();
    }
}

function cancelVoiceRecording() {
    clearInterval(voiceRecTimerInterval);
    if (isRecording && !voiceUsingPcm && mediaRecorder && mediaRecorder.state !== 'inactive') {
        voiceCancelRequested = true;
        mediaRecorder.stop();
    }
    isRecording = false;
    voicePcmChunks = [];
    cleanupVoiceCaptureNodes();
    document.getElementById('voice-record-btn')?.classList.remove('recording');
    const bar = document.getElementById('voice-recorder-bar');
    if (bar) bar.style.display = 'none';
    const player = document.getElementById('voice-preview-player');
    if (player) {
        player.pause();
        player.removeAttribute('src');
    }
    if (pendingVoiceUrl) {
        URL.revokeObjectURL(pendingVoiceUrl);
        pendingVoiceUrl = null;
    }
    pendingVoiceFile = null;
}

async function confirmSendVoiceRecording() {
    if (!pendingVoiceFile) return;
    const sendBtn = document.getElementById('voice-send-btn');
    if (sendBtn) {
        if (sendBtn.disabled) return;
        sendBtn.disabled = true;
    }
    const fileToSend = pendingVoiceFile;
    cancelVoiceRecording();
    try {
        await uploadFileToWhatsApp(fileToSend, 'audio', { isVoiceNote: true });
    } finally {
        if (sendBtn) sendBtn.disabled = false;
    }
}

async function uploadFileToWhatsApp(file, type, options = {}) {
    if (!currentLeadId || !file) return;

    // Determine type if not provided
    if (!type) {
        type = 'document';
        if (file.type.startsWith('image/')) type = 'image';
        else if (file.type.startsWith('video/')) type = 'video';
        else if (file.type.startsWith('audio/')) type = 'audio';
    }

    const formData = new FormData();
    formData.append('file', file);
    formData.append('type', type);
    if (options && options.isVoiceNote) {
        formData.append('is_voice_note', 'true');
    }

    const chatWindow = document.getElementById('chat-window');
    const bubble = document.createElement('div');
    bubble.className = `bubble admin`;
    
    const timeStr = formatWhatsAppTime(Date.now());
    const tempId = 'tick-' + Date.now();
    const timeHtml = `<div style="font-size: 0.7rem; opacity: 0.6; text-align: right; margin-top: 4px; display: flex; justify-content: flex-end; align-items: center; gap: 4px;">
        <span>${timeStr}</span>
        <span id="${tempId}">🕓</span>
    </div>`;
    
    bubble.innerHTML = `👨‍💻 Admin: Sending [${type}]...` + timeHtml;
    const targetGroup = appendTodayDividerIfNeeded(chatWindow);
    targetGroup.appendChild(bubble);
    chatWindow.scrollTop = chatWindow.scrollHeight;

    try {
        const response = await fetch(`/api/admin/leads/${currentLeadId}/media`, {
            method: 'POST',
            body: formData
        });
        
        const tickSpan = document.getElementById(tempId);
        if (response.ok) {
            const data = await response.json();
            const sentOk = data.sentToWhatsApp !== false;
            if (tickSpan) tickSpan.innerText = sentOk ? '✅' : '❌';
            
            // Add delete button dynamically if we got the ID
            if (data.id && tickSpan) {
                const deleteSvg = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" style="width: 14px; height: 14px; color: #ef4444;"><path stroke-linecap="round" stroke-linejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" /></svg>`;
                const deleteBtn = document.createElement('button');
                deleteBtn.innerHTML = deleteSvg;
                deleteBtn.title = "Delete message";
                deleteBtn.style = "background:none; border:none; cursor:pointer; padding: 0; opacity: 1; margin-right: 4px; display: flex; align-items: center;";
                deleteBtn.onclick = function() { deleteMessage(data.id, this); };
                tickSpan.parentNode.insertBefore(deleteBtn, tickSpan.previousSibling);
            }
            
            // Automatically pause AI locally since admin sent media
            if (!isAiPaused) {
                isAiPaused = true;
                updateToggleBtn();

    const activeLead = allLeadsCache.find(l => l.id === currentLeadId);
    if (activeLead && (activeLead.ad_id || activeLead.matched_campaign_id || activeLead.source === 'META_CTWA_AD')) {
        const adTitle = activeLead.matched_campaign_name || activeLead.ad_headline || 'Click-to-WhatsApp Meta Ad';
        const adBanner = document.createElement('div');
        adBanner.style.cssText = 'align-self: center; max-width: 90%; background: rgba(255,255,255,0.92); color: #334155; border: 1px solid #cbd5e1; border-radius: 10px; padding: 8px 12px; font-size: 0.74rem; text-align: center; box-shadow: 0 1px 3px rgba(0,0,0,0.06); margin-bottom: 4px;';
        adBanner.innerHTML = `<div style="font-weight: 700; color: #1e40af;">📣 Customer clicked Meta Ad: ${escapeHtmlSafe(adTitle)}</div>`
            + (activeLead.matched_welcome_message
                ? `<div style="margin-top: 3px; color: #047857;">💬 Welcome Message shown on WhatsApp: “${escapeHtmlSafe(activeLead.matched_welcome_message)}”</div>`
                : '');
        chatWindow.appendChild(adBanner);
    }
            }
            
            // Update bubble text to show it sent
            let mediaHtml = `<a href="${data.url}" target="_blank">View File</a>`;
            if (type === 'audio') mediaHtml = `<br><audio controls preload="metadata" src="${data.url}" style="margin-top:5px; width: 240px; max-width: 100%;"></audio>`;
            else if (type === 'image') mediaHtml = `<br><img src="${data.url}" style="margin-top:5px; max-width: 220px; border-radius: 6px;" />`;
            else if (type === 'video') mediaHtml = `<br><video controls src="${data.url}" style="margin-top:5px; max-width: 220px; border-radius: 6px;"></video>`;
            
            const errHtml = !sentOk ? `<div style="font-size: 0.72rem; color: #dc2626; margin-top: 4px; font-weight: 600;">⚠️ ${escapeHtmlSafe(data.error || 'Not delivered to WhatsApp')}</div>` : '';
            bubble.innerHTML = `👨‍💻 Admin: [${type.toUpperCase()}] ${mediaHtml}${errHtml}` + timeHtml;
            const replacedTick = document.getElementById(tempId);
            if (replacedTick) replacedTick.innerText = sentOk ? '✅' : '❌';
            if (!sentOk) {
                alert('Media saved in dashboard, but WhatsApp delivery failed: ' + (data.error || 'Unknown error'));
            }
        } else {
            if (tickSpan) tickSpan.innerText = '❌';
            alert('Failed to send media to WhatsApp');
        }
    } catch (err) {
        console.error(err);
        const tickSpan = document.getElementById(tempId);
        if (tickSpan) tickSpan.innerText = '❌';
        alert('Error sending media');
    }
}

let pendingMediaFile = null;

function handleMediaUpload(event) {
    const file = event.target.files[0];
    if (!file) return;
    
    pendingMediaFile = file;
    const container = document.getElementById('media-preview-container');
    container.innerHTML = ''; // clear old

    const objectUrl = URL.createObjectURL(file);
    
    if (file.type.startsWith('image/')) {
        container.innerHTML = `<img src="${objectUrl}" style="max-width: 100%; max-height: 300px; border-radius: 4px;" />`;
    } else if (file.type.startsWith('video/')) {
        container.innerHTML = `<video controls src="${objectUrl}" style="max-width: 100%; max-height: 300px; border-radius: 4px;"></video>`;
    } else if (file.type.startsWith('audio/')) {
        container.innerHTML = `<audio controls src="${objectUrl}" style="max-width: 100%;"></audio>`;
    } else {
        container.innerHTML = `<div style="padding: 40px; font-weight: bold;">📄 Document selected</div>`;
    }

    document.getElementById('media-preview-modal').style.display = 'flex';
    event.target.value = ''; // reset so we can select the same file again if needed
}

function cancelMediaSend() {
    pendingMediaFile = null;
    document.getElementById('media-preview-modal').style.display = 'none';
}

async function confirmMediaSend() {
    if (!pendingMediaFile) return;
    const btn = document.getElementById('confirm-media-btn');
    btn.disabled = true;
    btn.innerText = 'Sending...';

    await uploadFileToWhatsApp(pendingMediaFile);

    btn.disabled = false;
    btn.innerText = 'Send';
    document.getElementById('media-preview-modal').style.display = 'none';
    pendingMediaFile = null;
}

// ============================================
// Meta Ads Manager Frontend Logic
// ============================================

let connectedAdAccounts = [];
let connectedPages = [];
let allCampaignsCache = [];
let uploadedAdImagePublicUrl = '';
let uploadedAdImageHash = '';
let uploadedAdMediaType = 'IMAGE'; // 'IMAGE' or 'VIDEO'
let uploadedAdVideoId = '';
let uploadedAdVideoUrl = '';
let activeAdPreviewTab = 'ad'; // 'ad' or 'destination'

function toggleAdsPanel() {
    const adsPanel = document.getElementById('ads-panel');
    if (!adsPanel) return;
    const isVisible = adsPanel.style.display === 'flex' || 
                      (window.getComputedStyle(adsPanel).display !== 'none' && adsPanel.style.display !== 'none');
    if (isVisible) {
        hideAdsPanel();
    } else {
        showAdsPanel();
    }
}

function showAdsPanel() {
    switchMainPanel('ads');
    fetchConnectedAccounts();
    fetchAdCampaigns();
}

function hideAdsPanel() {
    if (currentLeadId) {
        switchMainPanel('detail');
    } else {
        switchMainPanel('empty');
    }
}

async function fetchConnectedAccounts() {
    const adAccountEl = document.getElementById('connected-ad-account');
    const pageEl = document.getElementById('connected-page');
    const igEl = document.getElementById('connected-instagram');
    const waBadge = document.getElementById('whatsapp-status-badge');
    const topUpBtn = document.getElementById('top-up-billing-btn');
    const balanceEl = document.getElementById('metric-account-balance');
    const spendEl = document.getElementById('metric-total-spend');

    try {
        const res = await fetch('/api/ads/accounts');
        const data = await res.json();
        if (data.success) {
            connectedAdAccounts = data.adAccounts || [];
            connectedPages = data.pages || [];

            // Update UI bar
            if (connectedAdAccounts.length > 0) {
                const acc = connectedAdAccounts[0];
                if (adAccountEl) adAccountEl.innerText = `${acc.name} (${acc.account_id})`;
                if (acc.min_daily_budget) {
                    applyMetaMinBudget(acc.min_daily_budget);
                }

                // Dynamically update Top Up link ONLY from live connected ad account data
                if (topUpBtn && acc.account_id) {
                    const bizParam = acc.business?.id ? `business_id=${encodeURIComponent(acc.business.id)}&` : '';
                    topUpBtn.href = `https://business.facebook.com/latest/billing_hub/accounts?${bizParam}payment_account_id=${encodeURIComponent(acc.account_id)}&asset_id=${encodeURIComponent(acc.account_id)}`;
                    topUpBtn.style.display = 'inline';
                } else if (topUpBtn) {
                    topUpBtn.style.display = 'none';
                }

                // Render Available Balance & Total Spend from Meta Account
                if (balanceEl) {
                    const currency = acc.currency === 'INR' ? '₹' : (acc.currency === 'USD' ? '$' : `${acc.currency} `);
                    
                    // 1. Check funding_source_details.display_string (e.g. "Available balance (₹39.99 INR)")
                    let displayedBalance = null;
                    if (acc.funding_source_details && acc.funding_source_details.display_string) {
                        const match = acc.funding_source_details.display_string.match(/[\d,.]+/);
                        if (match) {
                            displayedBalance = `${currency}${match[0]}`;
                        }
                    }

                    // 2. Fallback to acc.balance if funding_source_details is not present
                    if (!displayedBalance) {
                        if (acc.balance !== undefined && acc.balance !== null && parseFloat(acc.balance) > 0) {
                            const balNum = (parseFloat(acc.balance) / 100).toFixed(2);
                            displayedBalance = `${currency}${balNum}`;
                        } else {
                            displayedBalance = `${currency}0.00`;
                        }
                    }

                    balanceEl.innerText = displayedBalance;

                    if (acc.amount_spent !== undefined && acc.amount_spent !== null) {
                        const spentNum = (parseFloat(acc.amount_spent) / 100).toFixed(2);
                        if (spendEl) spendEl.innerText = `${currency}${spentNum}`;
                    }
                }
            } else {
                if (adAccountEl) adAccountEl.innerText = 'Not Connected (Set META_ADS_ACCESS_TOKEN in .env)';
                if (topUpBtn) topUpBtn.style.display = 'none';
                if (balanceEl) balanceEl.innerText = '—';
                if (spendEl) spendEl.innerText = '—';
            }

            if (connectedPages.length > 0) {
                const p = connectedPages[0];
                if (pageEl) pageEl.innerText = p.name;
                const previewPageName = document.querySelector('#preview-image-box')?.parentElement?.querySelector('div[style*="font-weight: 600"]');
                if (previewPageName) previewPageName.innerText = p.name;

                if (p.instagram_business_account) {
                    if (igEl) igEl.innerText = `@${p.instagram_business_account.username || 'Connected'}`;
                } else {
                    if (igEl) igEl.innerText = 'Linked via Page';
                }
            } else {
                if (pageEl) pageEl.innerText = 'Not Connected';
                if (igEl) igEl.innerText = 'Not Connected';
            }

            // WhatsApp status check based on live .env credentials
            if (waBadge) {
                if (data.whatsappConnected) {
                    waBadge.innerText = 'WhatsApp Connected: Active';
                    waBadge.style.background = '#dcfce7';
                    waBadge.style.color = '#15803d';
                    waBadge.style.borderColor = '#86efac';
                } else {
                    waBadge.innerText = 'WhatsApp: Disconnected (.env)';
                    waBadge.style.background = '#fee2e2';
                    waBadge.style.color = '#b91c1c';
                    waBadge.style.borderColor = '#fca5a5';
                }
            }
            populateWhatsAppNumbers();
        } else {
            connectedAdAccounts = [];
            connectedPages = [];
            if (adAccountEl) adAccountEl.innerText = 'Not Connected (.env)';
            if (pageEl) pageEl.innerText = 'Not Connected';
            if (igEl) igEl.innerText = 'Not Connected';
            if (topUpBtn) topUpBtn.style.display = 'none';
            if (waBadge) {
                waBadge.innerText = 'WhatsApp: Disconnected (.env)';
                waBadge.style.background = '#fee2e2';
                waBadge.style.color = '#b91c1c';
                waBadge.style.borderColor = '#fca5a5';
            }
        }
    } catch (err) {
        console.warn('Could not fetch accounts:', err);
        connectedAdAccounts = [];
        connectedPages = [];
        if (adAccountEl) adAccountEl.innerText = 'Not Connected (.env)';
        if (pageEl) pageEl.innerText = 'Not Connected';
        if (igEl) igEl.innerText = 'Not Connected';
        if (topUpBtn) topUpBtn.style.display = 'none';
        if (waBadge) {
            waBadge.innerText = 'WhatsApp: Unavailable';
            waBadge.style.background = '#fee2e2';
            waBadge.style.color = '#b91c1c';
            waBadge.style.borderColor = '#fca5a5';
        }
    }
}

let currentCampaignTab = 'all';

function switchCampaignTab(tab) {
    currentCampaignTab = tab;
    document.querySelectorAll('.campaigns-tab-btn').forEach(btn => btn.classList.remove('active'));
    const activeBtn = document.getElementById(`tab-camp-${tab}`);
    if (activeBtn) activeBtn.classList.add('active');
    renderCampaignsTable();
}

async function fetchAdCampaigns() {
    const tbody = document.getElementById('campaigns-table-body');
    const badge = document.getElementById('campaigns-count-badge');
    if (badge) badge.innerText = 'Syncing...';
    try {
        const res = await fetch('/api/ads/campaigns');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const campaigns = await res.json();
        allCampaignsCache = Array.isArray(campaigns) ? campaigns : [];
        renderCampaignsTable();
    } catch (err) {
        console.error('Error fetching campaigns:', err);
        allCampaignsCache = [];
        if (badge) {
            badge.innerText = 'Error';
            badge.style.background = '#fee2e2';
            badge.style.color = '#b91c1c';
        }
        if (tbody) {
            tbody.innerHTML = `<tr><td colspan="6" style="padding: 2.5rem; text-align: center; color: #ef4444; font-weight: 500;">Failed to load campaigns: ${err.message}. <button onclick="fetchAdCampaigns()" style="margin-left: 8px; text-decoration: underline; background: none; border: none; color: #3b82f6; cursor: pointer; font-weight: 600;">Click to Retry</button></td></tr>`;
        }
    }
}

function renderCampaignsTable() {
    const tbody = document.getElementById('campaigns-table-body');
    const mobileList = document.getElementById('campaigns-mobile-list');
    const badge = document.getElementById('campaigns-count-badge');
    if (!tbody) return;
    tbody.innerHTML = '';
    if (mobileList) mobileList.innerHTML = '';

    if (!Array.isArray(allCampaignsCache) || allCampaignsCache.length === 0) {
        if (badge) {
            badge.innerText = '0 Campaigns';
            badge.style.background = '#f3f4f6';
            badge.style.color = '#6b7280';
        }
        tbody.innerHTML = `<tr><td colspan="6" style="padding: 2.5rem; text-align: center; color: var(--text-secondary);">No campaigns yet. Click <strong>✨ Create Campaign</strong> to build one with AI!</td></tr>`;
        if (mobileList) {
            mobileList.innerHTML = `<div style="padding: 2rem 1rem; text-align: center; color: var(--text-secondary); font-size: 0.86rem;">No campaigns yet. Click <strong>✨ Create Campaign</strong> to build one with AI!</div>`;
        }
        const activeMetric = document.getElementById('metric-active-campaigns');
        if (activeMetric) activeMetric.innerText = '0';
        return;
    }

    // Sort: Drafts ALWAYS come first (unapproved drafts top priority, then approved drafts, then live campaigns)
    const sortedCampaigns = [...allCampaignsCache].sort((a, b) => {
        const isDraftA = String(a.status || '').toUpperCase() === 'DRAFT' || !a.published || a.source !== 'META_LIVE';
        const isDraftB = String(b.status || '').toUpperCase() === 'DRAFT' || !b.published || b.source !== 'META_LIVE';
        if (isDraftA && !isDraftB) return -1;
        if (!isDraftA && isDraftB) return 1;
        // Among drafts: unapproved first
        if (isDraftA && isDraftB) {
            if (!a.approved && b.approved) return -1;
            if (a.approved && !b.approved) return 1;
        }
        return 0;
    });

    const draftCampaigns = sortedCampaigns.filter(c => String(c.status || '').toUpperCase() === 'DRAFT' || !c.published || c.source !== 'META_LIVE');
    const liveCampaigns = sortedCampaigns.filter(c => c.source === 'META_LIVE' || (c.published && String(c.status || '').toUpperCase() !== 'DRAFT'));

    // Update tab badges
    const badgeTabAll = document.getElementById('badge-tab-all');
    if (badgeTabAll) badgeTabAll.innerText = sortedCampaigns.length;
    const badgeTabDrafts = document.getElementById('badge-tab-drafts');
    if (badgeTabDrafts) badgeTabDrafts.innerText = draftCampaigns.length;
    const badgeTabLive = document.getElementById('badge-tab-live');
    if (badgeTabLive) badgeTabLive.innerText = liveCampaigns.length;

    if (badge) {
        badge.innerText = `${sortedCampaigns.length} Campaign${sortedCampaigns.length === 1 ? '' : 's'}`;
        badge.style.background = '#dbeafe';
        badge.style.color = '#1e40af';
    }

    let campaignsToRender = sortedCampaigns;
    if (currentCampaignTab === 'drafts') {
        campaignsToRender = draftCampaigns;
    } else if (currentCampaignTab === 'live') {
        campaignsToRender = liveCampaigns;
    }

    if (campaignsToRender.length === 0) {
        const emptyMsg = currentCampaignTab === 'drafts'
            ? 'No draft campaigns right now. Click <strong>✨ Create Campaign</strong> to create a new draft!'
            : 'No live Meta campaigns found for this account.';
        tbody.innerHTML = `<tr><td colspan="6" style="padding: 2.5rem; text-align: center; color: var(--text-secondary);">${emptyMsg}</td></tr>`;
        if (mobileList) {
            mobileList.innerHTML = `<div style="padding: 2rem 1rem; text-align: center; color: var(--text-secondary); font-size: 0.86rem;">${emptyMsg}</div>`;
        }
        return;
    }

    let activeCount = 0;
    campaignsToRender.forEach((c, idx) => {
        try {
            if (!c) return;
            const statusUpper = String(c.status || 'DRAFT').toUpperCase();
            if (statusUpper === 'ACTIVE') activeCount++;

            const isDraft = statusUpper === 'DRAFT' || (!c.published && !c.meta_campaign_id) || (c.source !== 'META_LIVE' && !c.published && !c.meta_campaign_id);
            const isApproved = !!c.approved;

            const tr = document.createElement('tr');
            tr.style.borderBottom = '1px solid var(--border-color)';
            tr.style.display = 'table-row';
            if (isDraft) {
                tr.className = 'campaign-row-draft';
            }

            const statusColor = statusUpper === 'ACTIVE' ? '#10b981' : (statusUpper === 'PAUSED' ? '#f59e0b' : '#d97706');
            
            let approvedBadge = '';
            if (isDraft) {
                approvedBadge = isApproved
                    ? `<span style="background: #dcfce7; color: #15803d; font-size: 0.72rem; font-weight: 700; padding: 4px 8px; border-radius: 12px; white-space: nowrap; display: inline-flex; align-items: center; gap: 4px;">✅ Approved</span>`
                    : `<span style="background: #fee2e2; color: #b91c1c; font-size: 0.72rem; font-weight: 700; padding: 4px 8px; border-radius: 12px; white-space: nowrap; display: inline-flex; align-items: center; gap: 4px;">⏳ Needs Approval</span>`;
            } else {
                approvedBadge = `<span style="background: #f1f5f9; color: #475569; font-size: 0.72rem; font-weight: 600; padding: 4px 8px; border-radius: 12px; white-space: nowrap;">Live Meta</span>`;
            }

            const campId = String(c.meta_campaign_id || c.id || idx);
            const safeCampId = campId.replace(/'/g, "\\'");
            let actionBtns = '';

            if (isDraft) {
                if (!isApproved) {
                    actionBtns += `<button onclick="approveCampaign('${safeCampId}', this)" style="background: #10b981; color: white; border: none; padding: 5px 12px; border-radius: 5px; cursor: pointer; font-size: 0.8rem; font-weight: 700; white-space: nowrap; box-shadow: 0 1px 2px rgba(0,0,0,0.1);">✅ Approve</button>`;
                } else if (!c.published && !c.meta_campaign_id) {
                    actionBtns += `<button onclick="publishCampaign('${safeCampId}', this)" style="background: #2563eb; color: white; border: none; padding: 5px 12px; border-radius: 5px; cursor: pointer; font-size: 0.8rem; font-weight: 700; white-space: nowrap; box-shadow: 0 1px 2px rgba(0,0,0,0.1);">🚀 Publish to Meta</button>`;
                }
                actionBtns += `<button onclick="editCampaignDraft('${safeCampId}')" style="background: transparent; color: #6366f1; border: 1px solid #a5b4fc; padding: 5px 10px; border-radius: 5px; cursor: pointer; font-size: 0.78rem; font-weight: 600; white-space: nowrap;">✏️ Edit</button>`;
                actionBtns += `<button onclick="editLiveCampaign('${safeCampId}')" style="background: transparent; color: #6366f1; border: 1px solid #a5b4fc; padding: 5px 10px; border-radius: 5px; cursor: pointer; font-size: 0.78rem; font-weight: 600; white-space: nowrap;">✏️ Edit</button>`;
                actionBtns += `<button onclick="viewCampaignDetails('${safeCampId}')" style="background: transparent; color: #0ea5e9; border: 1px solid #0ea5e9; padding: 5px 10px; border-radius: 5px; cursor: pointer; font-size: 0.78rem; font-weight: 600; white-space: nowrap;">🖼️ View Ad</button>`;
                actionBtns += `<button onclick="deleteCampaignDraft('${safeCampId}', this)" style="background: transparent; color: #ef4444; border: 1px solid #fca5a5; padding: 5px 10px; border-radius: 5px; cursor: pointer; font-size: 0.78rem; font-weight: 600; white-space: nowrap;" title="Delete this draft">🗑️ Delete</button>`;
            } else {
                if (statusUpper === 'ACTIVE') {
                    actionBtns += `<button onclick="toggleCampaignStatus('${safeCampId}', 'PAUSED', this)" style="background: #f59e0b; color: white; border: none; padding: 5px 12px; border-radius: 5px; cursor: pointer; font-size: 0.8rem; font-weight: 600; white-space: nowrap;">Pause</button>`;
                } else {
                    actionBtns += `<button onclick="toggleCampaignStatus('${safeCampId}', 'ACTIVE', this)" style="background: #10b981; color: white; border: none; padding: 5px 12px; border-radius: 5px; cursor: pointer; font-size: 0.8rem; font-weight: 600; white-space: nowrap;">Resume</button>`;
                }
                actionBtns += `<button onclick="editLiveCampaign('${safeCampId}')" style="background: transparent; color: #6366f1; border: 1px solid #a5b4fc; padding: 5px 10px; border-radius: 5px; cursor: pointer; font-size: 0.78rem; font-weight: 600; white-space: nowrap;">✏️ Edit</button>`;
                actionBtns += `<button onclick="viewCampaignDetails('${safeCampId}')" style="background: transparent; color: #0ea5e9; border: 1px solid #0ea5e9; padding: 5px 10px; border-radius: 5px; cursor: pointer; font-size: 0.78rem; font-weight: 600; white-space: nowrap;">🖼️ View Ad</button>`;
                actionBtns += `<button onclick="viewCampaignInsights('${safeCampId}')" style="background: transparent; color: #3b82f6; border: 1px solid #3b82f6; padding: 5px 10px; border-radius: 5px; cursor: pointer; font-size: 0.78rem; font-weight: 600; white-space: nowrap;">Insights</button>`;
            }

            const rawBudget = c.dailyBudget !== undefined && c.dailyBudget !== null && c.dailyBudget !== '' ? c.dailyBudget : (c.budget || '500');
            const displayBudget = Number(rawBudget) > 0 ? `₹${rawBudget}/day` : (rawBudget === 0 || rawBudget === '0' ? 'Account Budget' : `₹${rawBudget}/day`);
            const displayName = c.name || 'Untitled Campaign';
            const displayId = c.meta_campaign_id || c.id || 'N/A';
            const displayDest = c.destinationType || 'WHATSAPP';
            const destLabelMap = {
                OUTCOME_ENGAGEMENT: 'Meta Engagement',
                OUTCOME_LEADS: 'Meta Leads',
                OUTCOME_AWARENESS: 'Awareness',
                OUTCOME_TRAFFIC: 'Traffic',
                OUTCOME_APP_PROMOTION: 'App Promotion',
                OUTCOME_SALES: 'Sales',
                WHATSAPP: 'WhatsApp Direct',
                AWARENESS: 'Awareness · Reach',
                WEBSITE: 'Traffic · Website',
                ENGAGEMENT: 'Engagement',
                LEAD_GENERATION: 'Instant Lead Form',
                APP_PROMOTION: 'App Promotion',
                SALES: 'Sales'
            };
            const friendlyDest = destLabelMap[displayDest] || displayDest;

            const aiProfileBadge = (c.aiProfileName || c.aiProfileId)
                ? `<span class="campaign-live-badge" style="background: #eef2ff; color: #4338ca; border-color: #c7d2fe;">🤖 ${escapeHtmlSafe(c.aiProfileName || c.aiProfileId)}</span>`
                : '';

            const typeBadge = isDraft
                ? `<span class="campaign-draft-badge">📝 LOCAL DRAFT</span>${aiProfileBadge}`
                : (statusUpper === 'ACTIVE'
                    ? `<span class="campaign-live-badge" style="background: #dcfce7; color: #15803d; border-color: #86efac;">🟢 LIVE META</span>${aiProfileBadge}`
                    : `<span class="campaign-live-badge" style="background: #f1f5f9; color: #475569; border-color: #cbd5e1;">⏸️ META PAUSED</span>${aiProfileBadge}`);

            let creativeSnippet = '';
            if (c.headline || c.primaryText) {
                const textPreview = (c.headline || c.primaryText || '').slice(0, 50);
                creativeSnippet = `<div style="font-size: 0.74rem; color: var(--text-secondary); margin-top: 2px; font-style: italic; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 280px;">“${textPreview}”</div>`;
            }

            let imageThumb = '';
            if (c.imageUrl) {
                imageThumb = `<img src="${escapeHtmlSafe(c.imageUrl)}" alt="Ad Poster" onclick="viewCampaignDetails('${safeCampId}')" title="Click to view ad poster" style="width: 40px; height: 40px; border-radius: 6px; object-fit: cover; border: 1px solid var(--border-color); flex-shrink: 0; cursor: pointer;" onerror="this.style.display='none'">`;
            }

            tr.innerHTML = `
                <td style="padding: 8px 12px; font-weight: 600; border-right: 1px solid var(--border-color); vertical-align: middle;">
                    <div style="display: flex; align-items: center; gap: 8px;">
                        ${imageThumb}
                        <div style="min-width: 0;">
                            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                                <span onclick="viewCampaignDetails('${safeCampId}')" style="color: var(--text-primary); font-size: 0.9rem; line-height: 1.25; font-weight: 700; cursor: pointer;" title="View Ad Poster & Details">${displayName}</span>
                                ${typeBadge}
                            </div>
                            ${creativeSnippet}
                            <div style="font-size: 0.7rem; color: var(--text-secondary); font-weight: normal; margin-top: 2px;">ID: ${displayId}</div>
                        </div>
                    </div>
                </td>
                <td style="padding: 8px 12px; border-right: 1px solid var(--border-color); vertical-align: middle;">
                    <span style="font-size: 0.75rem; background: var(--table-header-bg); padding: 3px 8px; border-radius: 4px; border: 1px solid var(--border-color); display: inline-block; font-weight: 600;">${friendlyDest}</span>
                </td>
                <td style="padding: 8px 12px; font-weight: 700; border-right: 1px solid var(--border-color); color: var(--text-primary); vertical-align: middle; white-space: nowrap; font-size: 0.85rem;">${displayBudget}</td>
                <td style="padding: 8px 12px; border-right: 1px solid var(--border-color); vertical-align: middle; text-align: center; white-space: nowrap;">${approvedBadge}</td>
                <td style="padding: 8px 12px; border-right: 1px solid var(--border-color); vertical-align: middle; text-align: center; white-space: nowrap;">
                    <span style="color: ${statusColor}; font-weight: 700; font-size: 0.8rem;">● ${statusUpper}</span>
                </td>
                <td style="padding: 8px 12px; text-align: right; vertical-align: middle; white-space: nowrap;">
                    <div style="display: inline-flex; gap: 6px; align-items: center; justify-content: flex-end;">${actionBtns}</div>
                </td>
            `;
            tbody.appendChild(tr);

            if (mobileList) {
                const statusBg = statusUpper === 'ACTIVE'
                    ? 'rgba(16, 185, 129, 0.14)'
                    : (statusUpper === 'PAUSED' ? 'rgba(245, 158, 11, 0.16)' : 'rgba(99, 102, 241, 0.14)');
                const statusLabel = isDraft
                    ? '📝 Draft'
                    : (statusUpper === 'ACTIVE' ? '● Active' : '⏸ Paused');
                const statusTextColor = isDraft ? '#4f46e5' : statusColor;
                const stageText = isDraft
                    ? (isApproved ? '✅ Ready to Publish' : '⏳ Needs Approval')
                    : '📡 Live on Meta';

                const card = document.createElement('div');
                card.className = 'campaign-mobile-card';
                card.innerHTML = `
                    <div class="campaign-card-top">
                        ${imageThumb}
                        <div style="flex: 1; min-width: 0;">
                            <div class="campaign-card-title">${displayName}</div>
                            ${creativeSnippet}
                        </div>
                        <span class="campaign-status-pill" style="background: ${statusBg}; color: ${statusTextColor};">${statusLabel}</span>
                    </div>
                    <div class="campaign-info-grid">
                        <div class="campaign-info-cell">
                            <span class="campaign-info-label">Goal</span>
                            <span class="campaign-info-value">${friendlyDest}</span>
                        </div>
                        <div class="campaign-info-cell">
                            <span class="campaign-info-label">Budget</span>
                            <span class="campaign-info-value">${displayBudget}</span>
                        </div>
                        <div class="campaign-info-cell">
                            <span class="campaign-info-label">Stage</span>
                            <span class="campaign-info-value">${stageText}</span>
                        </div>
                        <div class="campaign-info-cell">
                            <span class="campaign-info-label">Campaign ID</span>
                            <span class="campaign-info-value campaign-id-val">${displayId}</span>
                        </div>
                    </div>
                    <div class="campaign-card-actions">
                        ${actionBtns}
                    </div>
                `;
                mobileList.appendChild(card);
            }
        } catch (rowErr) {
            console.error('Error rendering row for campaign:', c, rowErr);
        }
    });

    const activeMetric = document.getElementById('metric-active-campaigns');
    if (activeMetric) activeMetric.innerText = activeCount;
}

let audienceMap = null;
let audienceMarker = null;
let audienceCircle = null;
let selectedLocationData = null; // Currently focused location on map
let selectedLocations = []; // Multiple selected locations
let locationSearchTimeout = null;
let locationWorldwideMode = false;
let userGeoContext = { country_code: '', country_name: '', region: '', city: '', lat: null, lon: null };

function inferCountryFromTimezone() {
    try {
        const tz = (Intl.DateTimeFormat().resolvedOptions().timeZone || '').toLowerCase();
        if (tz.includes('kolkata') || tz.includes('calcutta') || tz.includes('india')) return 'IN';
        if (tz.includes('dubai') || tz.includes('muscat')) return 'AE';
        if (tz.includes('riyadh')) return 'SA';
        if (tz.includes('doha')) return 'QA';
        if (tz.includes('bahrain')) return 'BH';
        if (tz.includes('kuwait')) return 'KW';
        if (tz.includes('london')) return 'GB';
        if (tz.includes('singapore')) return 'SG';
        if (tz.startsWith('america/')) return 'US';
    } catch (e) {}
    return '';
}

function updateLocationScopeBadge() {
    const badge = document.getElementById('location-scope-badge');
    if (!badge) return;
    if (locationWorldwideMode || !userGeoContext.country_code) {
        badge.innerText = userGeoContext.country_code ? '🌐 Worldwide (Tap for Local)' : '🌐 Worldwide Search';
        badge.style.background = '#f1f5f9';
        badge.style.borderColor = '#cbd5e1';
        badge.style.color = '#475569';
        return;
    }
    const label = [userGeoContext.city || userGeoContext.region, userGeoContext.country_code].filter(Boolean).join(', ');
    badge.innerText = `📍 Priority: ${label}`;
    badge.style.background = '#eff6ff';
    badge.style.borderColor = '#bfdbfe';
    badge.style.color = '#1d4ed8';
}

function toggleLocationScope() {
    locationWorldwideMode = !locationWorldwideMode;
    updateLocationScopeBadge();
    const input = document.getElementById('camp-location-search');
    if (input && input.value.trim().length >= 2) {
        handleLocationInput(input.value);
    }
}

async function detectUserGeoContext(forceRefresh = false) {
    if (!forceRefresh && userGeoContext.country_code && userGeoContext.region) {
        updateLocationScopeBadge();
        return userGeoContext;
    }
    if (!userGeoContext.country_code) {
        const tzCountry = inferCountryFromTimezone();
        if (tzCountry) userGeoContext.country_code = tzCountry;
    }
    updateLocationScopeBadge();

    try {
        const res = await fetch('/api/ads/my-location');
        const data = await res.json();
        if (data && data.country_code) {
            userGeoContext = {
                country_code: String(data.country_code || userGeoContext.country_code || '').toUpperCase(),
                country_name: data.country_name || '',
                region: data.region || '',
                city: data.city || '',
                lat: data.lat || userGeoContext.lat || null,
                lon: data.lon || userGeoContext.lon || null
            };
        }
    } catch (e) {}

    // If browser geolocation permission was already granted earlier, refine silently without prompting
    try {
        if (navigator.permissions && navigator.geolocation) {
            const perm = await navigator.permissions.query({ name: 'geolocation' });
            if (perm.state === 'granted') {
                navigator.geolocation.getCurrentPosition(async (pos) => {
                    try {
                        const lat = pos.coords.latitude;
                        const lon = pos.coords.longitude;
                        const r = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json`);
                        const g = await r.json();
                        const addr = g.address || {};
                        userGeoContext = {
                            country_code: String(addr.country_code || userGeoContext.country_code || '').toUpperCase(),
                            country_name: addr.country || userGeoContext.country_name || '',
                            region: addr.state || userGeoContext.region || '',
                            city: addr.suburb || addr.neighbourhood || addr.city || addr.town || addr.village || userGeoContext.city || '',
                            lat,
                            lon
                        };
                        updateLocationScopeBadge();
                    } catch (err) {}
                }, () => {}, { maximumAge: 600000, timeout: 4000 });
            }
        }
    } catch (e) {}

    updateLocationScopeBadge();
    return userGeoContext;
}

async function useCurrentLocationForAd() {
    const btn = document.getElementById('use-my-location-btn');
    if (btn) {
        btn.disabled = true;
        btn.innerText = 'Detecting...';
    }
    try {
        if (navigator.geolocation) {
            const pos = await new Promise((resolve, reject) => {
                navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 8000 });
            });
            const lat = pos.coords.latitude;
            const lon = pos.coords.longitude;
            const revRes = await fetch(`https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=json`);
            const revData = await revRes.json();
            const addr = revData.address || {};
            const area = addr.suburb || addr.neighbourhood || addr.city_district || addr.city || addr.town || addr.village || addr.county || 'Current Location';
            const state = addr.state || '';
            const country = addr.country || '';
            const cc = String(addr.country_code || '').toUpperCase();

            userGeoContext = {
                country_code: cc || userGeoContext.country_code,
                country_name: country,
                region: state,
                city: area,
                lat,
                lon
            };
            locationWorldwideMode = false;
            updateLocationScopeBadge();

            const fullLabel = [area, state, country].filter(Boolean).join(', ');
            await selectLocation(fullLabel, { country_code: cc, region: state, lat, lon });
            return;
        }
        throw new Error('Geolocation unsupported');
    } catch (err) {
        // Fallback to IP-detected city/region
        await detectUserGeoContext(true);
        const fallbackLabel = [userGeoContext.city || userGeoContext.region, userGeoContext.region !== userGeoContext.city ? userGeoContext.region : '', userGeoContext.country_name]
            .filter(Boolean)
            .join(', ');
        if (fallbackLabel) {
            await selectLocation(fallbackLabel, {
                country_code: userGeoContext.country_code,
                region: userGeoContext.region,
                lat: userGeoContext.lat,
                lon: userGeoContext.lon
            });
        } else {
            alert('Could not detect your current location automatically. Please type your city or neighborhood above.');
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerText = '🎯 Pin Current Location';
        }
    }
}

let editingCampaignDraftId = null;
let editingLiveCampaignId = null;
window._editingLiveMetaRefs = null;

function validateWelcomeMessage() {
    const input = document.getElementById('camp-welcome-message');
    const countEl = document.getElementById('camp-welcome-count');
    const errEl = document.getElementById('camp-welcome-error');
    const val = input ? input.value : '';
    const len = val.length;
    const isValid = len <= 300;

    if (countEl) {
        countEl.innerText = `${len} / 300`;
        countEl.style.color = isValid ? 'var(--text-secondary)' : '#dc2626';
    }
    if (input) {
        input.style.borderColor = isValid ? 'var(--border-color)' : '#dc2626';
    }
    if (errEl) {
        errEl.style.display = isValid ? 'none' : 'block';
    }
    return isValid;
}

function validateCampaignCreativeFields() {
    let valid = true;

    const primEl = document.getElementById('camp-primary-text');
    const primCount = document.getElementById('camp-primary-count');
    const primErr = document.getElementById('camp-primary-error');
    if (primEl) {
        const val = primEl.value || '';
        const len = val.length;
        if (primCount) {
            primCount.innerText = `${len} / 2200`;
            primCount.style.color = len > 2200 ? '#dc2626' : 'var(--text-secondary)';
        }
        if (len > 2200) {
            valid = false;
            primEl.style.borderColor = '#dc2626';
            if (primErr) { primErr.innerText = '⚠️ Primary text cannot exceed 2200 characters.'; primErr.style.color = '#dc2626'; primErr.style.display = 'block'; }
        } else if (/\*\*[^*]+\*\*/.test(val)) {
            primEl.style.borderColor = 'var(--border-color)';
            if (primErr) { primErr.innerText = 'ℹ️ Meta ads render plain text — **bold** markdown will appear literally.'; primErr.style.color = '#d97706'; primErr.style.display = 'block'; }
        } else {
            primEl.style.borderColor = 'var(--border-color)';
            if (primErr) primErr.style.display = 'none';
        }
    }

    const headEl = document.getElementById('camp-headline');
    const headCount = document.getElementById('camp-headline-count');
    const headErr = document.getElementById('camp-headline-error');
    if (headEl) {
        const len = (headEl.value || '').length;
        if (headCount) {
            headCount.innerText = `${len} / 255 (40 rec.)`;
            headCount.style.color = len > 255 ? '#dc2626' : (len > 40 ? '#d97706' : 'var(--text-secondary)');
        }
        if (len > 255) {
            valid = false;
            headEl.style.borderColor = '#dc2626';
            if (headErr) { headErr.innerText = '⚠️ Headline cannot exceed 255 characters.'; headErr.style.display = 'block'; }
        } else {
            headEl.style.borderColor = 'var(--border-color)';
            if (headErr) headErr.style.display = 'none';
        }
    }

    const descEl = document.getElementById('camp-description');
    const descCount = document.getElementById('camp-description-count');
    const descErr = document.getElementById('camp-description-error');
    if (descEl) {
        const len = (descEl.value || '').length;
        if (descCount) {
            descCount.innerText = `${len} / 255 (30 rec.)`;
            descCount.style.color = len > 255 ? '#dc2626' : (len > 30 ? '#d97706' : 'var(--text-secondary)');
        }
        if (len > 255) {
            valid = false;
            descEl.style.borderColor = '#dc2626';
            if (descErr) { descErr.innerText = '⚠️ Description cannot exceed 255 characters.'; descErr.style.display = 'block'; }
        } else {
            descEl.style.borderColor = 'var(--border-color)';
            if (descErr) descErr.style.display = 'none';
        }
    }

    const preEl = document.getElementById('camp-prefilled-message');
    const preCount = document.getElementById('camp-prefilled-count');
    const preErr = document.getElementById('camp-prefilled-error');
    if (preEl) {
        const len = (preEl.value || '').length;
        if (preCount) {
            preCount.innerText = `${len} / 80`;
            preCount.style.color = len > 80 ? '#dc2626' : 'var(--text-secondary)';
        }
        if (len > 80) {
            valid = false;
            preEl.style.borderColor = '#dc2626';
            if (preErr) { preErr.innerText = `⚠️ Pre-filled message cannot exceed 80 characters (Meta limit). Currently ${len} / 80.`; preErr.style.display = 'block'; }
        } else {
            preEl.style.borderColor = 'var(--border-color)';
            if (preErr) preErr.style.display = 'none';
        }
    }

    return valid;
}

function validateBudgetField() {
    const budgetEl = document.getElementById('camp-budget');
    const errEl = document.getElementById('camp-budget-error');
    if (!budgetEl) return true;
    const val = Number(budgetEl.value || 0);
    const minVal = Number(metaMinDailyBudget || 94);
    const isValid = Number.isFinite(val) && val >= minVal;
    budgetEl.style.borderColor = isValid ? 'var(--border-color)' : '#dc2626';
    if (errEl) {
        if (!isValid) {
            errEl.innerText = `⚠️ Daily budget must be at least ₹${minVal}.00.`;
            errEl.style.display = 'block';
        } else {
            errEl.style.display = 'none';
        }
    }
    return isValid;
}

function validateAgeRange() {
    const minEl = document.getElementById('camp-age-min');
    const maxEl = document.getElementById('camp-age-max');
    const errEl = document.getElementById('camp-age-error');
    if (!minEl || !maxEl) return true;
    const minAge = parseInt(minEl.value, 10);
    const maxAge = parseInt(maxEl.value, 10);
    let msg = '';
    if (Number.isNaN(minAge) || Number.isNaN(maxAge) || minAge < 18 || maxAge > 65) {
        msg = '⚠️ Age must be between 18 and 65.';
    } else if (minAge > maxAge) {
        msg = '⚠️ Minimum age cannot be greater than maximum age.';
    }
    minEl.style.borderColor = msg ? '#dc2626' : 'var(--border-color)';
    maxEl.style.borderColor = msg ? '#dc2626' : 'var(--border-color)';
    if (errEl) {
        errEl.innerText = msg;
        errEl.style.display = msg ? 'block' : 'none';
    }
    return !msg;
}

function validateLocationConflicts() {
    const errEl = document.getElementById('camp-location-error');
    if (!errEl) return true;
    const hasCountry = selectedLocations.some(l => l.type === 'country');
    const hasRegion = selectedLocations.some(l => l.type === 'region');
    const hasSubArea = selectedLocations.some(l => l.type !== 'country' && l.type !== 'region');

    let warn = '';
    if (hasCountry && (hasRegion || hasSubArea)) {
        warn = '⚠️ Country-wide targeting overlaps with specific states/cities — Meta will broaden reach to the whole country.';
    } else if (hasRegion && hasSubArea) {
        warn = '⚠️ Entire State targeting overlaps with city/radius pins — Meta will target the entire state.';
    }
    errEl.innerText = warn;
    errEl.style.display = warn ? 'block' : 'none';
    return true;
}

function validateCampaignForm() {
    const dest = document.getElementById('camp-destination')?.value || 'WHATSAPP';
    const errors = [];
    if (dest === 'WHATSAPP' && !validateWelcomeMessage()) {
        errors.push('Welcome Message exceeds 300 characters.');
    } else {
        validateWelcomeMessage();
    }
    if (!validateCampaignCreativeFields()) {
        errors.push('One or more ad creative text fields exceed Meta character limits.');
    }
    if (!validateBudgetField()) {
        errors.push(`Daily budget must be at least ₹${metaMinDailyBudget}.`);
    }
    if (!validateAgeRange()) {
        errors.push('Age range must be between 18 and 65 with Min ≤ Max.');
    }
    validateLocationConflicts();

    const banner = document.getElementById('camp-form-error-banner');
    if (banner) {
        if (errors.length > 0) {
            banner.innerText = '⚠️ Please fix before saving: ' + errors.join(' ');
            banner.style.display = 'block';
        } else {
            banner.style.display = 'none';
        }
    }
    return { valid: errors.length === 0, errors };
}

let _livePlacementRestrictionMsg = '';
function updatePlacementIgStatus(liveRestrictedMsg) {
    if (liveRestrictedMsg !== undefined) {
        _livePlacementRestrictionMsg = liveRestrictedMsg || '';
    }
    const el = document.getElementById('camp-placement-ig-status');
    if (!el) return;

    const placements = document.getElementById('camp-placements')?.value || 'ADVANTAGE_PLUS';
    const page = (connectedPages && connectedPages[0]) || null;
    const connType = page?.instagram_connection_type
        || (page?.instagram_business_account?.id ? 'business'
            : (page?.connected_instagram_account?.id ? 'connected'
                : (page?.page_instagram_account?.id ? 'page_instagram'
                    : (page?.page_backed_instagram_account?.id ? 'page_backed' : 'none'))));
    const igHandle = page?.instagram_business_account?.username
        || page?.connected_instagram_account?.username
        || page?.page_instagram_account?.username
        || '';

    const messages = [];
    if (_livePlacementRestrictionMsg) {
        messages.push(_livePlacementRestrictionMsg);
    }
    if (placements === 'ADVANTAGE_PLUS') {
        messages.push('⚡ Meta Advantage+ Placements ON — Meta automatically optimizes delivery across all eligible placements.');
    }

    if (page && connType === 'page_backed' && placements !== 'FACEBOOK_ONLY') {
        messages.push('ℹ️ Instagram account not linked to this Facebook Page yet (using Page backup). Link Instagram in Meta Business Suite for full IG Feed & Stories delivery.');
    } else if (page && connType === 'none' && placements !== 'FACEBOOK_ONLY') {
        messages.push('ℹ️ No Instagram account linked to this Page. Connect your Instagram Business account to your Page in Meta Business Suite.');
    } else if (page && (connType === 'business' || connType === 'connected' || connType === 'page_instagram') && placements !== 'FACEBOOK_ONLY') {
        messages.push(`✅ Instagram connected${igHandle ? ` (@${igHandle})` : ''} — ready for Feeds, Stories & Reels.`);
    }

    if (messages.length === 0) {
        el.style.display = 'none';
        el.innerText = '';
        return;
    }

    const hasIgWarn = Boolean(page) && (connType === 'page_backed' || connType === 'none') && placements !== 'FACEBOOK_ONLY';
    const isWarn = Boolean(_livePlacementRestrictionMsg) || hasIgWarn;
    el.style.display = 'block';
    el.style.background = _livePlacementRestrictionMsg ? '#fff7ed' : (isWarn ? '#fffbeb' : '#ecfdf5');
    el.style.border = `1px solid ${_livePlacementRestrictionMsg ? '#fdba74' : (isWarn ? '#fde68a' : '#a7f3d0')}`;
    el.style.color = _livePlacementRestrictionMsg ? '#9a3412' : (isWarn ? '#92400e' : '#065f46');
    el.innerText = messages.join('\n');
}

function openNewCampaignModal() {
    editingCampaignDraftId = null;
    editingLiveCampaignId = null;
    window._editingLiveMetaRefs = null;

    const saveBtn = document.getElementById('camp-save-draft-btn');
    if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.innerText = '💾 Save Draft';
    }
    const destSelect = document.getElementById('camp-destination');
    if (destSelect) destSelect.disabled = false;
    const liveBanner = document.getElementById('camp-live-edit-banner');
    if (liveBanner) liveBanner.style.display = 'none';
    const formErrBanner = document.getElementById('camp-form-error-banner');
    if (formErrBanner) formErrBanner.style.display = 'none';

    uploadedAdMediaType = 'IMAGE';
    uploadedAdVideoId = '';
    uploadedAdVideoUrl = '';
    uploadedAdImagePublicUrl = '';
    uploadedAdImageHash = '';
    const mediaStatusEl = document.getElementById('camp-media-upload-status');
    if (mediaStatusEl) { mediaStatusEl.style.display = 'none'; mediaStatusEl.innerText = ''; }
    const fileInput = document.getElementById('camp-image-file');
    if (fileInput) fileInput.value = '';
    const welcomeInput = document.getElementById('camp-welcome-message');
    if (welcomeInput) welcomeInput.value = 'Hi! Please let us know how we can help you.';
    const prefilledInput = document.getElementById('camp-prefilled-message');
    if (prefilledInput) prefilledInput.value = 'Hello! Can I get more info on this?';
    const musicChk = document.getElementById('camp-advantage-music');
    if (musicChk) musicChk.checked = false;
    const placementsEl = document.getElementById('camp-placements');
    if (placementsEl) placementsEl.value = 'ADVANTAGE_PLUS';
    updatePlacementIgStatus('');
    validateWelcomeMessage();
    validateCampaignCreativeFields();
    validateBudgetField();
    validateAgeRange();
    validateLocationConflicts();
    switchAdPreviewTab('ad');

    document.getElementById('campaign-modal').style.display = 'flex';
    detectUserGeoContext();
    
    // Set default start date and time if empty
    const startDateInput = document.getElementById('camp-start-date');
    const startTimeInput = document.getElementById('camp-start-time');
    if (startDateInput && !startDateInput.value) {
        const now = new Date();
        const year = now.getFullYear();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        startDateInput.value = `${year}-${month}-${day}`;
        
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        if (startTimeInput) startTimeInput.value = `${hours}:${minutes}`;
    }

    if (selectedLocationData) {
        setTimeout(() => initAudienceMap(), 200);
    }

    // Populate WhatsApp phone numbers from connected page & saved AI profiles
    populateWhatsAppNumbers();
    populateCampaignAiProfiles('');
}

function syncLeafletMapWithLocation(loc) {
    if (!loc) return;
    const isWhole = Boolean(loc.isWholeArea || loc.type === 'region' || loc.type === 'country');
    const radiusBar = document.getElementById('map-radius-bar');
    const wholeBar = document.getElementById('map-whole-region-bar');
    if (radiusBar) radiusBar.style.display = isWhole ? 'none' : 'flex';
    if (wholeBar) wholeBar.style.display = isWhole ? 'flex' : 'none';

    const slider = document.getElementById('camp-radius-slider');
    const display = document.getElementById('radius-val-display');
    if (slider) slider.value = loc.radiusKm || 40;
    if (display) display.innerText = loc.radiusKm || 40;

    if (!audienceMap) return;
    const zoom = isWhole ? (loc.type === 'country' ? 4 : 7) : 10;
    audienceMap.setView([loc.lat, loc.lon], zoom);

    const popupHtml = isWhole
        ? `<b>${escapeHtmlSafe(loc.name)}</b><br>${loc.type === 'country' ? 'Whole Country Targeting' : 'Whole State / Region Targeting'}`
        : `<b>${escapeHtmlSafe(loc.name)}</b><br>Target Radius: ${loc.radiusKm} km`;

    if (audienceMarker) {
        audienceMarker.setLatLng([loc.lat, loc.lon]);
        audienceMarker.setPopupContent(popupHtml).openPopup();
    }
    if (audienceCircle) {
        if (isWhole) {
            if (audienceMap.hasLayer(audienceCircle)) {
                audienceMap.removeLayer(audienceCircle);
            }
        } else {
            if (!audienceMap.hasLayer(audienceCircle)) {
                audienceCircle.addTo(audienceMap);
            }
            audienceCircle.setLatLng([loc.lat, loc.lon]);
            audienceCircle.setRadius((loc.radiusKm || 40) * 1000);
        }
    }
}

function renderSelectedLocations() {
    const container = document.getElementById('selected-locations-container');
    if (!container) return;
    container.innerHTML = '';

    selectedLocations.forEach((loc, idx) => {
        const isWhole = Boolean(loc.isWholeArea || loc.type === 'region' || loc.type === 'country');
        const badgeText = isWhole
            ? (loc.type === 'country' ? 'Whole Country' : 'Whole State')
            : `+${loc.radiusKm} km`;
        const chip = document.createElement('div');
        chip.style.cssText = `display: inline-flex; align-items: center; gap: 8px; background: ${isWhole ? '#0f766e' : '#2563eb'}; color: white; padding: 6px 12px; border-radius: 20px; font-size: 0.85rem; font-weight: 600; cursor: pointer;`;
        chip.innerHTML = `
            <span onclick="focusLocationOnMap(${idx})">${isWhole ? '🗺️' : '📍'} ${escapeHtmlSafe(loc.name)}</span>
            <span style="font-size: 0.75rem; background: rgba(255,255,255,0.25); color: white; border-radius: 10px; padding: 2px 8px;">${badgeText}</span>
            <button type="button" onclick="removeLocationChip(${idx})" style="background: none; border: none; color: white; cursor: pointer; font-size: 1rem; line-height: 1; padding: 0 2px;">✖</button>
        `;
        container.appendChild(chip);
    });

    const hiddenLocs = document.getElementById('camp-locations');
    if (hiddenLocs) {
        hiddenLocs.value = selectedLocations.length > 0 ? selectedLocations.map(l => l.name).join(', ') : 'India';
    }
    if (typeof validateLocationConflicts === 'function') validateLocationConflicts();
}

function renderLocationChips() {
    return renderSelectedLocations();
}

function focusLocationOnMap(idx) {
    if (!selectedLocations[idx]) return;
    selectedLocationData = selectedLocations[idx];
    syncLeafletMapWithLocation(selectedLocationData);
}

function removeLocationChip(idx) {
    selectedLocations.splice(idx, 1);
    renderLocationChips();
    if (selectedLocations.length === 0) {
        clearSelectedLocation();
    } else {
        focusLocationOnMap(selectedLocations.length - 1);
    }
}

function clearSelectedLocation() {
    selectedLocationData = null;
    selectedLocations = [];
    renderLocationChips();
    document.getElementById('no-location-msg').style.display = 'block';
    document.getElementById('map-wrapper').style.display = 'none';
    document.getElementById('camp-locations').value = 'India';
    document.getElementById('camp-location-search').value = '';
}

function initAudienceMap() {
    const mapContainer = document.getElementById('audience-map');
    if (!mapContainer || !selectedLocationData) return;

    document.getElementById('map-wrapper').style.display = 'block';

    if (!audienceMap) {
        const isWhole = Boolean(selectedLocationData.isWholeArea || selectedLocationData.type === 'region' || selectedLocationData.type === 'country');
        const initialZoom = isWhole ? (selectedLocationData.type === 'country' ? 4 : 7) : 9;
        audienceMap = L.map('audience-map').setView([selectedLocationData.lat, selectedLocationData.lon], initialZoom);
        
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '© OpenStreetMap contributors',
            maxZoom: 18
        }).addTo(audienceMap);

        audienceCircle = L.circle([selectedLocationData.lat, selectedLocationData.lon], {
            color: '#2563eb',
            fillColor: '#3b82f6',
            fillOpacity: 0.28,
            weight: 2,
            radius: (selectedLocationData.radiusKm || 40) * 1000
        });
        if (!isWhole) audienceCircle.addTo(audienceMap);

        audienceMarker = L.marker([selectedLocationData.lat, selectedLocationData.lon]).addTo(audienceMap);
    } else {
        audienceMap.invalidateSize();
    }
    syncLeafletMapWithLocation(selectedLocationData);
}

function centerMapOnSelected() {
    if (!audienceMap || !selectedLocationData) return;
    const isWhole = Boolean(selectedLocationData.isWholeArea || selectedLocationData.type === 'region' || selectedLocationData.type === 'country');
    const zoom = isWhole ? (selectedLocationData.type === 'country' ? 4 : 7) : 9;
    audienceMap.setView([selectedLocationData.lat, selectedLocationData.lon], zoom);
}

function updateAudienceRadius(km) {
    const radiusNum = parseInt(km, 10);
    if (selectedLocationData) {
        selectedLocationData.radiusKm = radiusNum;
        renderLocationChips();
    }
    
    document.getElementById('radius-val-display').innerText = radiusNum;
    const chipRadius = document.getElementById('chip-radius');
    if (chipRadius) chipRadius.innerText = radiusNum;

    if (audienceCircle) {
        audienceCircle.setRadius(radiusNum * 1000);
    }
    if (audienceMarker && selectedLocationData) {
        audienceMarker.setPopupContent(`<b>${selectedLocationData.name}</b><br>Target Radius: ${radiusNum} km`);
    }
}

// Live Autocomplete with crystal-clear high contrast styling
async function handleLocationInput(query) {
    clearTimeout(locationSearchTimeout);
    const dropdown = document.getElementById('location-suggestions-dropdown');
    
    if (!query || query.trim().length < 2) {
        dropdown.style.display = 'none';
        dropdown.innerHTML = '';
        return;
    }

    locationSearchTimeout = setTimeout(async () => {
        try {
            if (!userGeoContext.country_code) {
                await detectUserGeoContext();
            }
            const params = new URLSearchParams({
                type: 'adgeolocation',
                q: query.trim()
            });
            if (locationWorldwideMode) {
                params.set('country_code', 'ALL');
            } else if (userGeoContext.country_code) {
                params.set('country_code', userGeoContext.country_code);
                if (userGeoContext.region) params.set('region', userGeoContext.region);
            }

            const res = await fetch(`/api/ads/targeting/search?${params.toString()}`);
            const data = await res.json();
            const suggestions = data.data || [];

            if (suggestions.length === 0) {
                dropdown.innerHTML = `<div style="padding: 12px 16px; font-size: 0.9rem; color: #64748b; background: #ffffff;">No locations found matching "<strong>${escapeHtmlSafe(query)}</strong>"</div>`;
                dropdown.style.display = 'block';
                return;
            }

            dropdown.innerHTML = '';
            suggestions.slice(0, 12).forEach(loc => {
                const item = document.createElement('div');
                item.style.padding = '10px 16px';
                item.style.cursor = 'pointer';
                item.style.borderBottom = '1px solid #f1f5f9';
                item.style.background = '#ffffff';
                item.style.display = 'flex';
                item.style.justifyContent = 'space-between';
                item.style.alignItems = 'center';
                item.style.transition = 'background 0.15s ease';

                item.onmouseenter = () => {
                    item.style.background = '#eff6ff';
                };
                item.onmouseleave = () => {
                    item.style.background = '#ffffff';
                };

                const regionStr = loc.region ? `, ${loc.region}` : '';
                const countryStr = loc.country_name ? `, ${loc.country_name}` : '';
                const fullName = `${loc.name}${regionStr}${countryStr}`;
                const typeLabel = loc.type ? loc.type.toUpperCase() : 'LOCATION';
                const isLocalMatch = userGeoContext.country_code &&
                    String(loc.country_code || '').toUpperCase() === userGeoContext.country_code &&
                    (!userGeoContext.region || String(loc.region || '').toLowerCase().includes(userGeoContext.region.toLowerCase()));
                const nearBadge = isLocalMatch
                    ? `<span style="font-size: 0.65rem; background: #dcfce7; color: #15803d; padding: 2px 6px; border-radius: 4px; font-weight: 700;">NEAR YOU</span>`
                    : '';

                item.innerHTML = `
                    <div style="text-align: left;">
                        <div style="font-weight: 700; font-size: 0.92rem; color: #0f172a; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
                            <span>${escapeHtmlSafe(loc.name)}</span>
                            ${nearBadge}
                        </div>
                        <div style="font-size: 0.78rem; color: #475569; margin-top: 2px;">${escapeHtmlSafe([loc.region, loc.country_name].filter(Boolean).join(', '))}</div>
                    </div>
                    <span style="font-size: 0.7rem; background: #e0e7ff; color: #3730a3; padding: 3px 8px; border-radius: 4px; font-weight: 700; letter-spacing: 0.5px;">${escapeHtmlSafe(typeLabel)}</span>
                `;

                item.onclick = () => selectLocation(fullName, loc);
                dropdown.appendChild(item);
            });

            dropdown.style.display = 'block';
        } catch (err) {
            console.error('Location search error:', err);
        }
    }, 250);
}

// Select location from dropdown & automatically Geocode + render Map
async function addSelectedLocation(fullName, locObj = {}) {
    const dropdown = document.getElementById('location-suggestions-dropdown');
    if (dropdown) dropdown.style.display = 'none';
    const searchInput = document.getElementById('camp-location-search');
    if (searchInput) searchInput.value = '';
    
    const radius = parseInt(document.getElementById('camp-radius-slider')?.value || 40, 10);
    const hasExplicitCoords = Number.isFinite(Number(locObj?.lat)) && Number.isFinite(Number(locObj?.lon));
    const locType = String(locObj?.type || 'custom').toLowerCase();
    const isWholeArea = locType === 'region' || locType === 'country';
    const newLoc = {
        name: fullName,
        type: locType,
        isWholeArea,
        lat: hasExplicitCoords ? Number(locObj.lat) : (Number(userGeoContext.lat) || 10.0),
        lon: hasExplicitCoords ? Number(locObj.lon) : (Number(userGeoContext.lon) || 76.0),
        radiusKm: isWholeArea ? null : radius,
        country_code: locObj?.country_code || '',
        region: locObj?.region || '',
        region_id: locObj?.region_id || (locType === 'region' ? locObj?.key : '') || '',
        metaKey: locObj?.key || null
    };

    if (!selectedLocations.some(l => l.name === fullName)) {
        selectedLocations.push(newLoc);
    }
    selectedLocationData = selectedLocations.find(l => l.name === fullName) || newLoc;

    renderSelectedLocations();
    document.getElementById('no-location-msg').style.display = 'none';

    // Geocode coordinates via OpenStreetMap Nominatim (constrained to country_code when known)
    if (!hasExplicitCoords) {
        try {
            const cc = String(locObj?.country_code || '').toLowerCase();
            const ccParam = cc ? `&countrycodes=${encodeURIComponent(cc)}` : '';
            const geoRes = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(fullName)}&format=json&limit=1${ccParam}`);
            const geoData = await geoRes.json();
            if (geoData && geoData.length > 0) {
                selectedLocationData.lat = parseFloat(geoData[0].lat);
                selectedLocationData.lon = parseFloat(geoData[0].lon);
            }
        } catch (e) {
            console.warn('Geocoding notice:', e.message);
        }
    }

    initAudienceMap();
    syncLeafletMapWithLocation(selectedLocationData);
}

function selectLocation(fullName, locObj = {}) {
    return addSelectedLocation(fullName, locObj);
}

// Close dropdown on outside click
document.addEventListener('click', (e) => {
    const dropdown = document.getElementById('location-suggestions-dropdown');
    const input = document.getElementById('camp-location-search');
    if (dropdown && e.target !== input && !dropdown.contains(e.target)) {
        dropdown.style.display = 'none';
    }
});

function closeCampaignModal() {
    editingCampaignDraftId = null;
    editingLiveCampaignId = null;
    window._editingLiveMetaRefs = null;
    const destSelect = document.getElementById('camp-destination');
    if (destSelect) destSelect.disabled = false;
    const liveBanner = document.getElementById('camp-live-edit-banner');
    if (liveBanner) liveBanner.style.display = 'none';
    document.getElementById('campaign-modal').style.display = 'none';
}

function hydrateCampaignLocationsFromTargeting(targeting = {}, fallbackLocationLabel = '', locationDetails = null) {
    selectedLocations = [];
    if (Array.isArray(locationDetails) && locationDetails.length > 0) {
        selectedLocations = locationDetails.map(l => ({ ...l }));
    } else {
        const geo = targeting.geo_locations || {};
        const savedLocNames = String(fallbackLocationLabel || '').split(',').map(s => s.trim()).filter(Boolean);
        let nameIdx = 0;

        if (Array.isArray(geo.regions)) {
            geo.regions.forEach(r => {
                const label = r.name || savedLocNames[nameIdx++] || `Region ${r.key}`;
                selectedLocations.push({
                    name: label,
                    type: 'region',
                    isWholeArea: true,
                    lat: 10.0,
                    lon: 76.0,
                    radiusKm: null,
                    region_id: r.key,
                    metaKey: r.key
                });
            });
        }
        if (Array.isArray(geo.countries)) {
            geo.countries.forEach(cc => {
                const label = savedLocNames[nameIdx++] || cc;
                selectedLocations.push({
                    name: label,
                    type: 'country',
                    isWholeArea: true,
                    lat: 20.5937,
                    lon: 78.9629,
                    radiusKm: null,
                    country_code: cc,
                    metaKey: cc
                });
            });
        }
        if (Array.isArray(geo.cities)) {
            geo.cities.forEach(c => {
                const label = c.name || savedLocNames[nameIdx++] || `City ${c.key}`;
                selectedLocations.push({
                    name: label,
                    type: 'city',
                    isWholeArea: false,
                    lat: 10.0,
                    lon: 76.0,
                    radiusKm: Number(c.radius) || 40,
                    metaKey: c.key
                });
            });
        }
        if (Array.isArray(geo.custom_locations)) {
            geo.custom_locations.forEach(cl => {
                const label = cl.name || savedLocNames[nameIdx++] || `${Number(cl.latitude).toFixed(3)}, ${Number(cl.longitude).toFixed(3)}`;
                selectedLocations.push({
                    name: label,
                    type: 'custom',
                    isWholeArea: false,
                    lat: Number(cl.latitude) || 10.0,
                    lon: Number(cl.longitude) || 76.0,
                    radiusKm: Number(cl.radius) || 40,
                    metaKey: null
                });
            });
        }
    }

    selectedLocationData = selectedLocations[0] || null;
    renderLocationChips();
    const noLocMsg = document.getElementById('no-location-msg');
    const mapWrap = document.getElementById('map-wrapper');
    if (selectedLocations.length > 0) {
        if (noLocMsg) noLocMsg.style.display = 'none';
        if (mapWrap) mapWrap.style.display = 'block';
    } else {
        if (noLocMsg) noLocMsg.style.display = 'block';
        if (mapWrap) mapWrap.style.display = 'none';
    }
}

function hydrateCampaignInterestsFromTargeting(targeting = {}) {
    selectedInterestsList = [];
    const flexSpec = Array.isArray(targeting.flexible_spec) ? targeting.flexible_spec[0] : null;
    if (flexSpec && typeof flexSpec === 'object') {
        Object.entries(flexSpec).forEach(([fieldKey, items]) => {
            if (!Array.isArray(items)) return;
            items.forEach(item => {
                if (!item || !item.id) return;
                selectedInterestsList.push({
                    id: item.id,
                    name: item.name || item.id,
                    type: fieldKey,
                    path: []
                });
            });
        });
    }
    renderSelectedInterests();
}

function editCampaignDraft(id) {
    const draft = (allCampaignsCache || []).find(c => String(c.id || c.meta_campaign_id) === String(id));
    if (!draft) {
        alert('Campaign draft not found.');
        return;
    }

    editingCampaignDraftId = String(draft.id || id);
    editingLiveCampaignId = null;
    window._editingLiveMetaRefs = null;

    const destSelect = document.getElementById('camp-destination');
    if (destSelect) destSelect.disabled = false;
    const liveBanner = document.getElementById('camp-live-edit-banner');
    if (liveBanner) liveBanner.style.display = 'none';
    const formErrBanner = document.getElementById('camp-form-error-banner');
    if (formErrBanner) formErrBanner.style.display = 'none';

    const saveBtn = document.getElementById('camp-save-draft-btn');
    if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.innerText = '💾 Update Draft';
    }

    const setVal = (elId, val) => {
        const el = document.getElementById(elId);
        if (el) el.value = val ?? '';
    };

    setVal('camp-name', draft.name || '');
    setVal('camp-primary-text', draft.primaryText || '');
    setVal('camp-headline', draft.headline || '');
    setVal('camp-description', draft.description || '');

    const isVideo = String(draft.mediaType || '').toUpperCase() === 'VIDEO' || Boolean(draft.videoUrl || draft.videoId);
    uploadedAdMediaType = isVideo ? 'VIDEO' : 'IMAGE';
    uploadedAdImagePublicUrl = draft.imageUrl || draft.thumbnailUrl || '';
    uploadedAdImageHash = draft.imageHash || draft.thumbnailHash || '';
    uploadedAdVideoUrl = draft.videoUrl || '';
    uploadedAdVideoId = draft.videoId || '';
    setVal('camp-image-url', isVideo ? (draft.videoUrl || draft.imageUrl || '') : (draft.imageUrl || ''));

    const fileInput = document.getElementById('camp-image-file');
    if (fileInput) fileInput.value = '';
    const mediaStatusEl = document.getElementById('camp-media-upload-status');
    if (mediaStatusEl) {
        if (isVideo && (uploadedAdVideoId || uploadedAdVideoUrl)) {
            mediaStatusEl.style.display = 'block';
            mediaStatusEl.innerText = '✅ Existing video ready';
        } else if (uploadedAdImageHash || uploadedAdImagePublicUrl) {
            mediaStatusEl.style.display = 'block';
            mediaStatusEl.innerText = '✅ Existing image ready';
        } else {
            mediaStatusEl.style.display = 'none';
            mediaStatusEl.innerText = '';
        }
    }

    const dest = draft.destinationType || 'WHATSAPP';
    setVal('camp-destination', dest);
    onDestinationChange(dest);

    setVal('camp-whatsapp-number', draft.whatsappPhoneNumber || '');
    setVal('camp-website-url', draft.websiteUrl || '');
    setVal('camp-welcome-message', draft.welcomeMessage || 'Hi! Please let us know how we can help you.');
    setVal('camp-prefilled-message', draft.prefilledMessage || 'Hello! Can I get more info on this?');

    const validPlacements = ['ADVANTAGE_PLUS', 'BOTH', 'INSTAGRAM_ONLY', 'FACEBOOK_ONLY'];
    let fallbackPlacement = 'ADVANTAGE_PLUS';
    if (Array.isArray(draft.targeting?.publisher_platforms)) {
        const p = draft.targeting.publisher_platforms;
        if (p.length === 1 && p[0] === 'instagram') fallbackPlacement = 'INSTAGRAM_ONLY';
        else if (p.length === 1 && p[0] === 'facebook') fallbackPlacement = 'FACEBOOK_ONLY';
        else if (p.length === 2 && p.includes('facebook') && p.includes('instagram')) fallbackPlacement = 'BOTH';
    }
    setVal('camp-placements', validPlacements.includes(draft.placements) ? draft.placements : fallbackPlacement);
    const budgetVal = draft.dailyBudget || draft.budget || '500';
    setVal('camp-budget', budgetVal);
    setVal('camp-budget-slider', budgetVal);
    onBudgetChange(budgetVal, 'input');

    const targeting = draft.targeting || {};
    setVal('camp-age-min', targeting.age_min || 21);
    setVal('camp-age-max', targeting.age_max || 65);
    const ageMinDisp = document.getElementById('age-min-display');
    const ageMaxDisp = document.getElementById('age-max-display');
    if (ageMinDisp) ageMinDisp.innerText = targeting.age_min || 21;
    if (ageMaxDisp) ageMaxDisp.innerText = (targeting.age_max || 65) == 65 ? '65+' : (targeting.age_max || 65);

    let genderVal = draft.gender || 'ALL';
    if (!draft.gender && Array.isArray(targeting.genders)) {
        if (targeting.genders.includes(1)) genderVal = 'MEN';
        else if (targeting.genders.includes(2)) genderVal = 'WOMEN';
    }
    const genderRadio = document.querySelector(`input[name="camp-gender"][value="${genderVal}"]`);
    if (genderRadio) genderRadio.checked = true;

    let startDateVal = draft.startDate || '';
    let startTimeVal = '00:00';
    if (draft.startTime && String(draft.startTime).includes('T')) {
        const dt = new Date(draft.startTime);
        if (!Number.isNaN(dt.getTime())) {
            if (!startDateVal) startDateVal = dt.toISOString().slice(0, 10);
            startTimeVal = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
        }
    }
    setVal('camp-start-date', startDateVal);
    setVal('camp-start-time', startTimeVal);

    const durationType = draft.durationType || 'CONTINUOUS';
    const durRadio = document.querySelector(`input[name="camp-duration-type"][value="${durationType}"]`);
    if (durRadio) durRadio.checked = true;
    if (typeof toggleEndDateUI === 'function') toggleEndDateUI(durationType === 'END_DATE');
    setVal('camp-end-date', draft.endDate || '');
    let endTimeVal = '23:59';
    if (draft.endTime && String(draft.endTime).includes('T')) {
        const edt = new Date(draft.endTime);
        if (!Number.isNaN(edt.getTime())) {
            endTimeVal = `${String(edt.getHours()).padStart(2, '0')}:${String(edt.getMinutes()).padStart(2, '0')}`;
        }
    }
    setVal('camp-end-time', endTimeVal);
    const bizHoursEl = document.getElementById('camp-business-hours');
    if (bizHoursEl) bizHoursEl.checked = Boolean(draft.businessHoursOnly);
    const musicChk = document.getElementById('camp-advantage-music');
    if (musicChk) musicChk.checked = Boolean(draft.advantageMusic);

    hydrateCampaignLocationsFromTargeting(targeting, draft.locations, draft.locationDetails);
    hydrateCampaignInterestsFromTargeting(targeting);

    switchAdPreviewTab('ad');
    document.getElementById('campaign-modal').style.display = 'flex';
    detectUserGeoContext();
    populateWhatsAppNumbers();
    populateCampaignAiProfiles(draft.aiProfileId || '');
    updatePlacementIgStatus('');
    validateWelcomeMessage();
    validateCampaignCreativeFields();
    validateBudgetField();
    validateAgeRange();
    validateLocationConflicts();
    updateAdPreview();
    if (selectedLocationData) {
        setTimeout(() => {
            initAudienceMap();
            syncLeafletMapWithLocation(selectedLocationData);
        }, 200);
    }
}

async function editLiveCampaign(id) {
    try {
        const res = await fetch(`/api/ads/campaigns/${encodeURIComponent(id)}/details`);
        const data = await res.json();
        const details = data.details || data.campaign;
        if (!res.ok || !details) {
            throw new Error(data.error || 'Failed to load live campaign details');
        }

        editingLiveCampaignId = String(id);
        editingCampaignDraftId = null;
        window._editingLiveMetaRefs = {
            adSetId: details.adSetId || null,
            adId: details.adId || null,
            pageId: details.pageId || null
        };

        const liveBanner = document.getElementById('camp-live-edit-banner');
        if (liveBanner) liveBanner.style.display = 'block';
        const formErrBanner = document.getElementById('camp-form-error-banner');
        if (formErrBanner) formErrBanner.style.display = 'none';

        const saveBtn = document.getElementById('camp-save-draft-btn');
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.innerText = '💾 Update on Meta';
        }

        const setVal = (elId, val) => {
            const el = document.getElementById(elId);
            if (el) el.value = val ?? '';
        };

        const firstAd = Array.isArray(details.ads) && details.ads.length > 0 ? details.ads[0] : {};
        setVal('camp-name', details.name || '');
        setVal('camp-primary-text', firstAd.primaryText || '');
        setVal('camp-headline', firstAd.headline || '');
        setVal('camp-description', firstAd.description || '');

        const isVideo = Boolean(firstAd.videoId || firstAd.videoUrl);
        uploadedAdMediaType = isVideo ? 'VIDEO' : 'IMAGE';
        uploadedAdImagePublicUrl = firstAd.imageUrl || firstAd.thumbnailUrl || '';
        uploadedAdImageHash = firstAd.imageHash || '';
        uploadedAdVideoUrl = firstAd.videoUrl || '';
        uploadedAdVideoId = firstAd.videoId || '';
        setVal('camp-image-url', isVideo ? (firstAd.videoUrl || firstAd.imageUrl || '') : (firstAd.imageUrl || ''));

        const fileInput = document.getElementById('camp-image-file');
        if (fileInput) fileInput.value = '';
        const mediaStatusEl = document.getElementById('camp-media-upload-status');
        if (mediaStatusEl) {
            if (uploadedAdImagePublicUrl || uploadedAdVideoUrl) {
                mediaStatusEl.style.display = 'block';
                mediaStatusEl.innerText = isVideo ? '✅ Live video attached' : '✅ Live image attached';
            } else {
                mediaStatusEl.style.display = 'none';
            }
        }

        const objective = String(details.objective || '').toUpperCase();
        const inferredDest = objective === 'OUTCOME_TRAFFIC' ? 'WEBSITE' : 'WHATSAPP';
        const destSelect = document.getElementById('camp-destination');
        if (destSelect) {
            destSelect.value = inferredDest;
            destSelect.disabled = true;
        }
        onDestinationChange(inferredDest);

        setVal('camp-welcome-message', details.welcomeMessage || firstAd.welcomeMessage || 'Hi! Please let us know how we can help you.');
        setVal('camp-prefilled-message', details.prefilledMessage || firstAd.prefilledMessage || 'Hello! Can I get more info on this?');
        const musicChkLive = document.getElementById('camp-advantage-music');
        if (musicChkLive) musicChkLive.checked = Boolean(details.advantageMusic);
        populateCampaignAiProfiles(details.aiProfileId || '');

        const budgetVal = details.dailyBudget || 500;
        setVal('camp-budget', budgetVal);
        setVal('camp-budget-slider', budgetVal);
        onBudgetChange(budgetVal, 'input');

        const rawTargeting = details.rawTargeting || {};
        const rawPlatforms = Array.isArray(rawTargeting.publisher_platforms) ? rawTargeting.publisher_platforms : [];
        let inferredPlacements = 'ADVANTAGE_PLUS';
        if (rawPlatforms.length === 1 && rawPlatforms[0] === 'instagram') inferredPlacements = 'INSTAGRAM_ONLY';
        else if (rawPlatforms.length === 1 && rawPlatforms[0] === 'facebook') inferredPlacements = 'FACEBOOK_ONLY';
        else if (rawPlatforms.length === 2 && rawPlatforms.includes('facebook') && rawPlatforms.includes('instagram')) inferredPlacements = 'BOTH';
        setVal('camp-placements', inferredPlacements);

        const posRestricted = [];
        if (Array.isArray(rawTargeting.facebook_positions) && rawTargeting.facebook_positions.length > 0 && !rawTargeting.facebook_positions.includes('feed')) {
            posRestricted.push(`FB: ${rawTargeting.facebook_positions.join(', ')}`);
        }
        if (Array.isArray(rawTargeting.instagram_positions) && rawTargeting.instagram_positions.length > 0 && !rawTargeting.instagram_positions.includes('stream')) {
            posRestricted.push(`IG: ${rawTargeting.instagram_positions.join(', ')}`);
        }
        const liveRestrictedNotice = posRestricted.length > 0
            ? `⚠️ Live Meta ad set is currently restricted to (${posRestricted.join(' | ')}). Saving with Meta Advantage+ Placements or Facebook & Instagram will restore Feed, Stories & Reels.`
            : '';

        setVal('camp-age-min', rawTargeting.age_min || details.targeting?.ageMin || 21);
        setVal('camp-age-max', rawTargeting.age_max || details.targeting?.ageMax || 65);

        let genderVal = 'ALL';
        if (Array.isArray(rawTargeting.genders)) {
            if (rawTargeting.genders.includes(1) && !rawTargeting.genders.includes(2)) genderVal = 'MEN';
            else if (rawTargeting.genders.includes(2) && !rawTargeting.genders.includes(1)) genderVal = 'WOMEN';
        }
        const genderRadio = document.querySelector(`input[name="camp-gender"][value="${genderVal}"]`);
        if (genderRadio) genderRadio.checked = true;

        if (details.stopTime) {
            const edt = new Date(details.stopTime);
            if (!Number.isNaN(edt.getTime())) {
                const endDur = document.querySelector('input[name="camp-duration-type"][value="END_DATE"]');
                if (endDur) endDur.checked = true;
                if (typeof toggleEndDateUI === 'function') toggleEndDateUI(true);
                setVal('camp-end-date', edt.toISOString().slice(0, 10));
                setVal('camp-end-time', `${String(edt.getHours()).padStart(2, '0')}:${String(edt.getMinutes()).padStart(2, '0')}`);
            }
        } else {
            const contDur = document.querySelector('input[name="camp-duration-type"][value="CONTINUOUS"]');
            if (contDur) contDur.checked = true;
            if (typeof toggleEndDateUI === 'function') toggleEndDateUI(false);
        }

        hydrateCampaignLocationsFromTargeting(rawTargeting, (details.targeting?.locations || []).join(', '));
        hydrateCampaignInterestsFromTargeting(rawTargeting);

        switchAdPreviewTab('ad');
        document.getElementById('campaign-modal').style.display = 'flex';
        detectUserGeoContext();
        populateWhatsAppNumbers();
        updatePlacementIgStatus(liveRestrictedNotice);
        validateWelcomeMessage();
        validateCampaignCreativeFields();
        validateBudgetField();
        validateAgeRange();
        validateLocationConflicts();
        updateAdPreview();
        if (selectedLocationData) {
            setTimeout(() => {
                initAudienceMap();
                syncLeafletMapWithLocation(selectedLocationData);
            }, 200);
        }
    } catch (err) {
        alert('Could not open live campaign editor: ' + err.message);
    }
}

function onDestinationChange(dest) {
    const waConfig = document.getElementById('whatsapp-number-config');
    const webConfig = document.getElementById('website-url-config');
    const needsWebUrl = ['WEBSITE', 'AWARENESS', 'APP_PROMOTION', 'SALES', 'ENGAGEMENT'].includes(dest);

    if (waConfig) {
        waConfig.style.display = (dest === 'WHATSAPP') ? 'block' : 'none';
    }
    if (webConfig) {
        webConfig.style.display = needsWebUrl ? 'block' : 'none';
    }

    const destLabel = document.getElementById('preview-destination-label');
    if (destLabel) {
        if (dest === 'WHATSAPP') {
            const num = (document.getElementById('camp-whatsapp-number')?.value || '').trim();
            destLabel.innerText = num ? `wa.me/${num} • WhatsApp` : 'wa.me • WhatsApp';
        } else if (dest === 'LEAD_GENERATION') {
            destLabel.innerText = 'Meta Instant Form';
        } else if (dest === 'AWARENESS') {
            destLabel.innerText = 'Brand Awareness • Reach';
        } else if (dest === 'ENGAGEMENT') {
            destLabel.innerText = 'Post Engagement';
        } else if (dest === 'APP_PROMOTION') {
            destLabel.innerText = 'App Store / Play Store';
        } else {
            const webUrl = (document.getElementById('camp-website-url')?.value || '').trim();
            if (webUrl.includes('wa.me')) {
                destLabel.innerText = 'wa.me • WhatsApp (Direct Link)';
            } else {
                try {
                    const host = new URL(webUrl).hostname;
                    destLabel.innerText = `${host} • ${dest === 'SALES' ? 'Shop Now' : 'Website'}`;
                } catch {
                    destLabel.innerText = dest === 'SALES' ? 'Shop Now • Website' : 'Website / WhatsApp Link';
                }
            }
        }
    }
}

function updateWebsitePreviewUrl(val) {
    const destLabel = document.getElementById('preview-destination-label');
    if (!destLabel) return;
    const clean = (val || '').trim();
    if (clean.includes('wa.me')) {
        destLabel.innerText = 'wa.me • WhatsApp (Direct Link)';
    } else {
        try {
            const host = new URL(clean).hostname;
            destLabel.innerText = `${host} • Website`;
        } catch {
            destLabel.innerText = clean || 'Website';
        }
    }
}

function populateWhatsAppNumbers() {
    const select = document.getElementById('camp-whatsapp-select');
    const input = document.getElementById('camp-whatsapp-number');
    if (!select || !input) return;

    select.innerHTML = '<option value="">-- Choose Linked Page Number --</option>';

    let defaultNumber = '';

    // Check connected pages for phone numbers (e.g. Kairali has +919497694866)
    if (connectedPages && connectedPages.length > 0) {
        connectedPages.forEach(p => {
            if (p.phone) {
                const opt = document.createElement('option');
                opt.value = p.phone;
                opt.innerText = `📱 ${p.name.trim()} (${p.phone})`;
                select.appendChild(opt);
                if (!defaultNumber) defaultNumber = p.phone;
            }
        });
    }

    const customOpt = document.createElement('option');
    customOpt.value = 'CUSTOM';
    customOpt.innerText = '➕ Custom Number (Type manually)';
    select.appendChild(customOpt);

    // If input is empty and we have a linked page number, prefill it!
    if (!input.value && defaultNumber) {
        select.value = defaultNumber;
        input.value = defaultNumber;
        updateWhatsAppPreviewNumber(defaultNumber);
    }
}

function onWhatsAppNumberSelect(val) {
    const input = document.getElementById('camp-whatsapp-number');
    if (!input) return;
    if (val && val !== 'CUSTOM') {
        input.value = val;
        updateWhatsAppPreviewNumber(val);
    } else if (val === 'CUSTOM') {
        input.value = '';
        input.focus();
    }
}

function updateWhatsAppPreviewNumber(val) {
    const cleanNum = (val || '').trim();
    const destLabel = document.getElementById('preview-destination-label');
    if (destLabel) {
        if (cleanNum) {
            destLabel.innerText = `wa.me/${cleanNum} • WhatsApp`;
        } else {
            destLabel.innerText = 'wa.me • WhatsApp';
        }
    }
}

function toggleEndDateUI(show) {
    const container = document.getElementById('end-date-container');
    if (container) {
        container.style.display = show ? 'block' : 'none';
    }
}

let metaMinDailyBudget = 94;

function applyMetaMinBudget(minPaise) {
    if (minPaise && Number(minPaise) > 0) {
        metaMinDailyBudget = Math.ceil(Number(minPaise) / 100);
    }
    const slider = document.getElementById('camp-budget-slider');
    const input = document.getElementById('camp-budget');
    const minLabel = document.getElementById('budget-min-label');
    const minInfo = document.getElementById('budget-min-info');
    if (slider) slider.min = metaMinDailyBudget;
    if (input) input.min = metaMinDailyBudget;
    if (minLabel) minLabel.innerText = `Min: ₹${metaMinDailyBudget}.00`;
    if (minInfo) minInfo.innerText = `ℹ️ ₹${metaMinDailyBudget}.00 is Meta's minimum daily budget for your ad account.`;
}

function onBudgetChange(val, source = 'slider') {
    const budgetSlider = document.getElementById('camp-budget-slider');
    const budgetInput = document.getElementById('camp-budget');
    const budgetDisplay = document.getElementById('budget-display');
    const summaryBudget = document.getElementById('summary-budget');
    const summaryGst = document.getElementById('summary-gst');
    const summaryTotal = document.getElementById('summary-total');

    const rawStr = String(val ?? '').trim();
    const parsed = rawStr === '' ? 0 : Math.max(0, Math.round(Number(rawStr) || 0));

    // When typing in the custom input, NEVER overwrite the input value mid-typing
    const displayNum = source === 'input'
        ? parsed
        : Math.max(metaMinDailyBudget, parsed || metaMinDailyBudget);

    if (budgetSlider) {
        const sliderVal = Math.min(Number(budgetSlider.max || 10000), Math.max(metaMinDailyBudget, displayNum));
        if (source !== 'slider') budgetSlider.value = sliderVal;
    }
    if (budgetInput && source !== 'input') {
        budgetInput.value = displayNum;
    }
    if (budgetDisplay) budgetDisplay.innerText = displayNum;

    const gst = Math.round(displayNum * 0.18 * 100) / 100;
    const total = Math.round((displayNum + gst) * 100) / 100;

    if (summaryBudget) summaryBudget.innerText = displayNum.toFixed(2);
    if (summaryGst) summaryGst.innerText = gst.toFixed(2);
    if (summaryTotal) summaryTotal.innerText = total.toFixed(2);
    if (typeof validateBudgetField === 'function') validateBudgetField();
}

function enforceMinBudget() {
    const budgetInput = document.getElementById('camp-budget');
    if (!budgetInput) return;
    const raw = String(budgetInput.value ?? '').trim();
    const parsed = Math.round(Number(raw) || 0);
    const clamped = Math.max(metaMinDailyBudget, parsed);
    onBudgetChange(clamped, 'blur');
}

async function runAiGeneration() {
    const productName = document.getElementById('ai-product-name').value;
    const description = document.getElementById('ai-product-desc').value;
    const destination = document.getElementById('camp-destination').value;
    const placements = document.getElementById('camp-placements').value;

    if (!productName || !description) {
        alert('Please enter a product name and description to generate AI ad copy.');
        return;
    }

    const btn = document.getElementById('btn-generate-ai');
    btn.disabled = true;
    btn.innerText = '✨ Generating High-Converting Copy...';

    try {
        const res = await fetch('/api/ads/generate-creative', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                productName,
                description,
                destination,
                platform: placements
            })
        });

        const data = await res.json();
        if (data.variations && data.variations.length > 0) {
            renderAiVariations(data.variations);
        } else {
            alert('Could not generate variations: ' + (data.error || 'Unknown error'));
        }
    } catch (err) {
        alert('Error: ' + err.message);
    } finally {
        btn.disabled = false;
        btn.innerText = '✨ Generate AI Ad Copy & Angles';
    }
}

function renderAiVariations(variations) {
    const container = document.getElementById('ai-variations-container');
    container.style.display = 'block';
    container.innerHTML = '<div style="font-weight: 600; font-size: 0.85rem; margin-bottom: 8px;">Select an AI Generated Variation to Apply:</div>';

    variations.forEach((v, idx) => {
        const card = document.createElement('div');
        card.style.background = 'var(--bg-surface)';
        card.style.border = '1px solid var(--border-color)';
        card.style.borderRadius = '6px';
        card.style.padding = '10px 14px';
        card.style.marginBottom = '8px';
        card.style.cursor = 'pointer';
        card.style.transition = 'border-color 0.2s';
        card.onmouseover = () => card.style.borderColor = '#3b82f6';
        card.onmouseout = () => card.style.borderColor = 'var(--border-color)';

        card.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                <span style="font-weight: 700; font-size: 0.85rem; color: #3b82f6;">${v.angle || `Option ${idx+1}`}</span>
                <span style="font-size: 0.75rem; background: #e0e7ff; color: #4338ca; padding: 2px 6px; border-radius: 4px;">Apply Copy ➔</span>
            </div>
            <div style="font-weight: 600; font-size: 0.9rem; margin-bottom: 4px;">"${v.headline}"</div>
            <div style="font-size: 0.8rem; color: var(--text-secondary);">${v.primaryText}</div>
        `;

        card.onclick = () => {
            document.getElementById('camp-headline').value = v.headline || '';
            document.getElementById('camp-primary-text').value = v.primaryText || '';
            document.getElementById('camp-description').value = v.description || '';
            updateAdPreview();
        };

        container.appendChild(card);
    });
}

function switchAdPreviewTab(tab) {
    activeAdPreviewTab = tab === 'destination' ? 'destination' : 'ad';
    const adBtn = document.getElementById('preview-tab-ad');
    const destBtn = document.getElementById('preview-tab-dest');
    const adCard = document.getElementById('preview-card-ad');
    const destCard = document.getElementById('preview-card-dest');

    if (adBtn) {
        adBtn.style.background = activeAdPreviewTab === 'ad' ? '#2563eb' : 'transparent';
        adBtn.style.color = activeAdPreviewTab === 'ad' ? '#ffffff' : 'var(--text-secondary)';
    }
    if (destBtn) {
        destBtn.style.background = activeAdPreviewTab === 'destination' ? '#00a884' : 'transparent';
        destBtn.style.color = activeAdPreviewTab === 'destination' ? '#ffffff' : 'var(--text-secondary)';
    }
    if (adCard) adCard.style.display = activeAdPreviewTab === 'ad' ? 'block' : 'none';
    if (destCard) {
        destCard.style.display = activeAdPreviewTab === 'destination' ? 'block' : 'none';
        if (activeAdPreviewTab === 'destination') {
            destCard.innerHTML = buildWhatsAppDestinationPreviewHtml();
        }
    }
}

function buildWhatsAppDestinationPreviewHtml() {
    const pageName = (connectedPages && connectedPages[0]?.name) || appBrandName || 'Business Account';
    const welcomeMsg = (document.getElementById('camp-welcome-message')?.value || '').trim() || 'Hi! Please let us know how we can help you.';
    const prefilledMsg = (document.getElementById('camp-prefilled-message')?.value || '').trim() || 'Hello! Can I get more info on this?';
    const headline = (document.getElementById('camp-headline')?.value || '').trim() || pageName;
    const rawInputUrl = document.getElementById('camp-image-url')?.value || '';
    const thumbUrl = uploadedAdImagePublicUrl || (!/\.(mp4|mov|m4v|webm)(\?|$)/i.test(rawInputUrl) ? rawInputUrl : '');

    const thumbHtml = thumbUrl
        ? `<img src="${escapeHtmlSafe(thumbUrl)}" alt="Ad" style="width: 40px; height: 40px; border-radius: 6px; object-fit: cover; flex-shrink: 0;">`
        : `<div style="width: 40px; height: 40px; border-radius: 6px; background: #e2e8f0; display: flex; align-items: center; justify-content: center; font-size: 1rem; flex-shrink: 0;">📣</div>`;

    return `
        <div style="background: #efeae2; color: #111b21; font-family: inherit; display: flex; flex-direction: column;">
            <!-- WhatsApp Chat Header -->
            <div style="background: #075e54; color: #ffffff; padding: 10px 12px; display: flex; align-items: center; gap: 10px;">
                <img src="/icon-192.png?v=5" alt="${escapeHtmlSafe(pageName)}" style="width: 34px; height: 34px; border-radius: 50%; object-fit: cover; background: #fff; flex-shrink: 0;">
                <div style="min-width: 0; flex: 1;">
                    <div style="font-size: 0.88rem; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtmlSafe(pageName)}</div>
                    <div style="font-size: 0.7rem; opacity: 0.85;">Business account</div>
                </div>
            </div>

            <!-- Chat Body -->
            <div style="padding: 12px; display: flex; flex-direction: column; gap: 10px; min-height: 220px;">
                <!-- Ad · View details mini card -->
                <div style="align-self: flex-end; background: #d9fdd3; border-radius: 8px; padding: 7px 9px; max-width: 85%; box-shadow: 0 1px 2px rgba(0,0,0,0.08); display: flex; align-items: center; gap: 8px;">
                    ${thumbHtml}
                    <div style="min-width: 0;">
                        <div style="font-size: 0.68rem; font-weight: 700; color: #059669;">Ad · View details</div>
                        <div style="font-size: 0.78rem; font-weight: 600; color: #111b21; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 170px;">${escapeHtmlSafe(headline)}</div>
                    </div>
                </div>

                <!-- Automated Welcome Greeting Bubble -->
                <div style="align-self: flex-start; background: #ffffff; border-radius: 8px; padding: 8px 11px; max-width: 85%; box-shadow: 0 1px 2px rgba(0,0,0,0.08);">
                    <div style="font-size: 0.82rem; line-height: 1.4; color: #111b21; white-space: pre-wrap;">${escapeHtmlSafe(welcomeMsg)}</div>
                    <div style="font-size: 0.65rem; color: #667781; margin-top: 4px; text-align: right;">Automated greeting</div>
                </div>
            </div>

            <!-- Bottom WhatsApp Input Bar with Pre-filled Customer Message -->
            <div style="background: #f0f2f5; padding: 8px 10px; display: flex; align-items: center; gap: 8px; border-top: 1px solid #e2e8f0;">
                <div style="flex: 1; background: #ffffff; border-radius: 20px; padding: 7px 12px; font-size: 0.8rem; color: #111b21; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; border: 1px solid #e5e7eb;">
                    ${escapeHtmlSafe(prefilledMsg)}
                </div>
                <div style="width: 32px; height: 32px; border-radius: 50%; background: #00a884; color: #ffffff; display: flex; align-items: center; justify-content: center; font-size: 0.88rem; flex-shrink: 0;">➤</div>
            </div>
        </div>
    `;
}

function openWaDestPreviewModal() {
    const modal = document.getElementById('wa-dest-preview-modal');
    const body = document.getElementById('wa-dest-preview-modal-body');
    if (body) body.innerHTML = buildWhatsAppDestinationPreviewHtml();
    if (modal) modal.style.display = 'flex';
}

function closeWaDestPreviewModal() {
    const modal = document.getElementById('wa-dest-preview-modal');
    if (modal) modal.style.display = 'none';
}

let activeAdPlacementPreview = 'fb_feed';

function switchAdPlacementPreview(placement) {
    const valid = ['fb_feed', 'ig_feed', 'stories', 'reels'];
    activeAdPlacementPreview = valid.includes(placement) ? placement : 'fb_feed';

    valid.forEach(p => {
        const btn = document.getElementById(`preview-place-${p}`);
        if (btn) {
            const isActive = p === activeAdPlacementPreview;
            btn.style.background = isActive ? '#2563eb' : '#ffffff';
            btn.style.color = isActive ? '#ffffff' : '#475569';
            btn.style.borderColor = isActive ? '#2563eb' : '#e5e7eb';
        }
    });

    const mapEls = {
        fb_feed: document.getElementById('preview-placement-fb'),
        ig_feed: document.getElementById('preview-placement-ig'),
        stories: document.getElementById('preview-placement-stories'),
        reels: document.getElementById('preview-placement-reels')
    };
    Object.entries(mapEls).forEach(([k, el]) => {
        if (el) el.style.display = (k === activeAdPlacementPreview) ? 'block' : 'none';
    });

    updateAdPreview();
}

function updateAdPreview() {
    const primaryText = document.getElementById('camp-primary-text').value || 'Transform your clinic with state-of-the-art VR rehabilitation.';
    const headline = document.getElementById('camp-headline').value || `Chat with ${appBrandName}`;
    const description = document.getElementById('camp-description').value || 'Instant responses on WhatsApp';
    const rawInputUrl = document.getElementById('camp-image-url').value;
    const isVideoByUrl = /\.(mp4|mov|m4v|webm)(\?|$)/i.test(rawInputUrl || '');
    const isVideo = uploadedAdMediaType === 'VIDEO' || isVideoByUrl;
    const mediaUrl = isVideo ? (uploadedAdVideoUrl || rawInputUrl) : (uploadedAdImagePublicUrl || rawInputUrl);
    const brandName = (connectedPages && connectedPages[0]?.name) || appBrandName || 'Your Brand';
    const hasAdvantageMusic = Boolean(document.getElementById('camp-advantage-music')?.checked);
    const musicBadgeHtml = hasAdvantageMusic
        ? `<div style="position: absolute; top: 44px; left: 10px; background: rgba(17,24,39,0.78); color: #fff; font-size: 0.65rem; font-weight: 700; padding: 3px 8px; border-radius: 999px; backdrop-filter: blur(4px);">🎵 Advantage+ Music</div>`
        : '';

    const destVal = document.getElementById('camp-destination')?.value || 'WHATSAPP';
    const ctaMap = {
        WHATSAPP: 'Send Message',
        AWARENESS: 'Learn More',
        WEBSITE: 'Learn More',
        ENGAGEMENT: 'Learn More',
        LEAD_GENERATION: 'Sign Up',
        APP_PROMOTION: 'Install Now',
        SALES: 'Shop Now'
    };
    const ctaLabel = ctaMap[destVal] || 'Send Message';
    const ctaBg = destVal === 'WHATSAPP' ? '#25d366' : '#1877f2';

    const brandEl = document.getElementById('preview-brand-name');
    if (brandEl) brandEl.innerText = brandName;
    document.getElementById('preview-primary-text').innerText = primaryText;
    document.getElementById('preview-headline').innerText = headline;
    document.getElementById('preview-desc').innerText = description;
    const fbCtaBtn = document.getElementById('preview-cta-btn-fb');
    if (fbCtaBtn) {
        fbCtaBtn.innerText = ctaLabel;
        fbCtaBtn.style.background = ctaBg;
    }

    const mediaHtml = mediaUrl
        ? (isVideo
            ? `<video src="${escapeHtmlSafe(mediaUrl)}" controls playsinline muted style="width: 100%; max-height: 360px; background: #000; display: block;"></video>`
            : `<img src="${escapeHtmlSafe(mediaUrl)}" style="width: 100%; height: 100%; object-fit: cover;" onerror="this.onerror=null; this.parentElement.innerHTML='<span style=\\'color:#9ca3af;font-size:0.85rem;\\'>Image loading failed</span>';" />`)
        : `<span style="color: #9ca3af; font-size: 0.85rem;">Ad Creative Media</span>`;

    const imgBox = document.getElementById('preview-image-box');
    if (imgBox && mediaUrl) {
        imgBox.innerHTML = mediaHtml;
    }

    // Instagram Feed Preview
    const igBox = document.getElementById('preview-placement-ig');
    if (igBox) {
        igBox.innerHTML = `
            <div style="padding: 9px 12px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #f3f4f6;">
                <div style="display: flex; align-items: center; gap: 8px; min-width: 0;">
                    <img src="/icon-192.png?v=5" alt="IG" style="width: 30px; height: 30px; border-radius: 50%; object-fit: cover; border: 2px solid #e1306c; flex-shrink: 0;">
                    <div style="min-width: 0;">
                        <div style="font-weight: 700; font-size: 0.82rem; color: #111; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtmlSafe(brandName)}</div>
                        <div style="font-size: 0.68rem; color: #6b7280;">Sponsored</div>
                    </div>
                </div>
                <span style="font-size: 0.9rem; color: #6b7280;">•••</span>
            </div>
            <div style="width: 100%; min-height: 210px; max-height: 360px; background: #f3f4f6; display: flex; align-items: center; justify-content: center; overflow: hidden;">
                ${mediaHtml}
            </div>
            <div style="background: ${ctaBg}; color: #ffffff; padding: 8px 12px; display: flex; align-items: center; justify-content: space-between; font-size: 0.8rem; font-weight: 700;">
                <span>${escapeHtmlSafe(ctaLabel)}</span>
                <span>›</span>
            </div>
            <div style="padding: 8px 12px; display: flex; justify-content: space-between; align-items: center; font-size: 1rem; color: #111;">
                <div style="display: flex; gap: 12px;"><span>♡</span><span>💬</span><span>➤</span></div>
                <span>🔖</span>
            </div>
            <div style="padding: 0 12px 10px 12px; font-size: 0.8rem; line-height: 1.4; color: #111; word-break: break-word;">
                <span style="font-weight: 700; margin-right: 4px;">${escapeHtmlSafe(brandName)}</span>${escapeHtmlSafe(primaryText)}
            </div>
        `;
    }

    // Stories (FB & IG 9:16) Preview
    const storiesBox = document.getElementById('preview-placement-stories');
    if (storiesBox) {
        const verticalMedia = mediaUrl
            ? (isVideo
                ? `<video src="${escapeHtmlSafe(mediaUrl)}" autoplay loop muted playsinline style="width: 100%; height: 100%; object-fit: cover; display: block;"></video>`
                : `<img src="${escapeHtmlSafe(mediaUrl)}" style="width: 100%; height: 100%; object-fit: cover; display: block;" />`)
            : `<div style="color: rgba(255,255,255,0.7); font-size: 0.85rem;">9:16 Story Creative</div>`;
        storiesBox.innerHTML = `
            <div style="position: relative; width: 100%; max-width: 260px; height: 420px; margin: 10px auto; border-radius: 14px; overflow: hidden; background: #111827; box-shadow: 0 6px 18px rgba(0,0,0,0.22); display: flex; align-items: center; justify-content: center;">
                ${verticalMedia}
                ${musicBadgeHtml}
                <div style="position: absolute; top: 0; left: 0; right: 0; padding: 8px 10px; background: linear-gradient(to bottom, rgba(0,0,0,0.65), transparent);">
                    <div style="display: flex; gap: 4px; margin-bottom: 8px;">
                        <div style="flex: 1; height: 2.5px; background: #ffffff; border-radius: 2px;"></div>
                        <div style="flex: 1; height: 2.5px; background: rgba(255,255,255,0.35); border-radius: 2px;"></div>
                    </div>
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <img src="/icon-192.png?v=5" alt="Story" style="width: 28px; height: 28px; border-radius: 50%; object-fit: cover; border: 1.5px solid #fff;">
                        <div>
                            <div style="font-size: 0.78rem; font-weight: 700; color: #fff;">${escapeHtmlSafe(brandName)}</div>
                            <div style="font-size: 0.65rem; color: rgba(255,255,255,0.85);">Sponsored</div>
                        </div>
                    </div>
                </div>
                <div style="position: absolute; bottom: 0; left: 0; right: 0; padding: 14px 12px; background: linear-gradient(to top, rgba(0,0,0,0.8), transparent); display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center;">
                    <div style="font-size: 0.74rem; color: #fff; line-height: 1.3; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">${escapeHtmlSafe(primaryText)}</div>
                    <div style="background: #ffffff; color: #111827; padding: 7px 16px; border-radius: 999px; font-size: 0.78rem; font-weight: 800; box-shadow: 0 2px 6px rgba(0,0,0,0.2);">^ ${escapeHtmlSafe(ctaLabel)}</div>
                </div>
            </div>
        `;
    }

    // Reels (FB & IG 9:16) Preview
    const reelsBox = document.getElementById('preview-placement-reels');
    if (reelsBox) {
        const verticalMedia = mediaUrl
            ? (isVideo
                ? `<video src="${escapeHtmlSafe(mediaUrl)}" autoplay loop muted playsinline style="width: 100%; height: 100%; object-fit: cover; display: block;"></video>`
                : `<img src="${escapeHtmlSafe(mediaUrl)}" style="width: 100%; height: 100%; object-fit: cover; display: block;" />`)
            : `<div style="color: rgba(255,255,255,0.7); font-size: 0.85rem;">9:16 Reels Creative</div>`;
        reelsBox.innerHTML = `
            <div style="position: relative; width: 100%; max-width: 260px; height: 420px; margin: 10px auto; border-radius: 14px; overflow: hidden; background: #0f172a; box-shadow: 0 6px 18px rgba(0,0,0,0.25); display: flex; align-items: center; justify-content: center;">
                ${verticalMedia}
                ${musicBadgeHtml}
                <div style="position: absolute; top: 10px; left: 12px; right: 12px; display: flex; justify-content: space-between; align-items: center; color: #fff; font-weight: 800; font-size: 0.85rem; text-shadow: 0 1px 4px rgba(0,0,0,0.6);">
                    <span>Reels</span>
                    <span>📷</span>
                </div>
                <div style="position: absolute; right: 10px; bottom: 72px; display: flex; flex-direction: column; align-items: center; gap: 12px; color: #fff; font-size: 1rem; text-shadow: 0 1px 4px rgba(0,0,0,0.7);">
                    <span>🤍</span><span>💬</span><span>➤</span><span>⋮</span>
                </div>
                <div style="position: absolute; bottom: 0; left: 0; right: 0; padding: 12px; background: linear-gradient(to top, rgba(0,0,0,0.88), transparent); color: #fff;">
                    <div style="display: flex; align-items: center; gap: 7px; margin-bottom: 5px;">
                        <img src="/icon-192.png?v=5" alt="Reel" style="width: 24px; height: 24px; border-radius: 50%; object-fit: cover; border: 1px solid #fff;">
                        <span style="font-size: 0.78rem; font-weight: 700;">${escapeHtmlSafe(brandName)}</span>
                        <span style="font-size: 0.65rem; background: rgba(255,255,255,0.2); padding: 1px 6px; border-radius: 4px;">Sponsored</span>
                    </div>
                    <div style="font-size: 0.72rem; opacity: 0.92; margin-bottom: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 195px;">${escapeHtmlSafe(primaryText)}</div>
                    <div style="background: ${ctaBg}; color: #fff; padding: 6px 10px; border-radius: 6px; font-size: 0.76rem; font-weight: 700; display: flex; justify-content: space-between; align-items: center;">
                        <span>${escapeHtmlSafe(ctaLabel)}</span>
                        <span>›</span>
                    </div>
                </div>
            </div>
        `;
    }

    const destCard = document.getElementById('preview-card-dest');
    if (destCard && activeAdPreviewTab === 'destination') {
        destCard.innerHTML = buildWhatsAppDestinationPreviewHtml();
    }
    const waModal = document.getElementById('wa-dest-preview-modal');
    const waModalBody = document.getElementById('wa-dest-preview-modal-body');
    if (waModal && waModal.style.display !== 'none' && waModalBody) {
        waModalBody.innerHTML = buildWhatsAppDestinationPreviewHtml();
    }
}

function captureVideoCoverThumbnail(file) {
    return new Promise((resolve) => {
        const video = document.createElement('video');
        video.preload = 'metadata';
        video.muted = true;
        video.playsInline = true;
        const objUrl = URL.createObjectURL(file);
        video.src = objUrl;

        const cleanup = () => {
            try { URL.revokeObjectURL(objUrl); } catch (e) {}
        };
        const grabFrame = () => {
            try {
                const canvas = document.createElement('canvas');
                canvas.width = video.videoWidth || 720;
                canvas.height = video.videoHeight || 720;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                canvas.toBlob((blob) => {
                    cleanup();
                    resolve(blob || null);
                }, 'image/jpeg', 0.85);
            } catch (e) {
                cleanup();
                resolve(null);
            }
        };

        video.onloadeddata = () => {
            const targetTime = Math.min(0.5, (video.duration || 1) / 2);
            try { video.currentTime = targetTime; } catch (e) { grabFrame(); }
        };
        video.onseeked = grabFrame;
        video.onerror = () => { cleanup(); resolve(null); };
        setTimeout(() => { cleanup(); resolve(null); }, 5000);
    });
}

async function handleAdImageUpload(event) {
    const file = event.target.files[0];
    if (!file) return;

    const statusEl = document.getElementById('camp-media-upload-status');
    const isVideo = (file.type && file.type.startsWith('video/')) || /\.(mp4|mov|m4v|webm)$/i.test(file.name || '');

    if (isVideo) {
        uploadedAdMediaType = 'VIDEO';
        uploadedAdVideoId = '';
        uploadedAdVideoUrl = URL.createObjectURL(file);
        uploadedAdImagePublicUrl = '';
        uploadedAdImageHash = '';
        updateAdPreview();

        if (statusEl) {
            statusEl.style.display = 'block';
            statusEl.style.color = '#2563eb';
            statusEl.innerText = '⏳ Uploading video & generating cover thumbnail for Meta...';
        }

        try {
            const adAccountId = (connectedAdAccounts && connectedAdAccounts[0]?.id) || '';

            // 1. Auto-capture cover thumbnail frame and upload to /api/ads/upload-image (required by Meta for Video Ads)
            const thumbPromise = (async () => {
                const thumbBlob = await captureVideoCoverThumbnail(file);
                if (!thumbBlob) return null;
                const thumbForm = new FormData();
                thumbForm.append('image', thumbBlob, 'video-thumbnail.jpg');
                if (adAccountId) thumbForm.append('adAccountId', adAccountId);
                const r = await fetch('/api/ads/upload-image', { method: 'POST', body: thumbForm });
                return r.json();
            })();

            // 2. Upload video to /api/ads/upload-video (Meta /advideos)
            const videoForm = new FormData();
            videoForm.append('video', file);
            if (adAccountId) videoForm.append('adAccountId', adAccountId);
            const videoPromise = fetch('/api/ads/upload-video', { method: 'POST', body: videoForm }).then(r => r.json());

            const [thumbData, videoData] = await Promise.all([thumbPromise, videoPromise]);
            if (thumbData && thumbData.publicUrl) {
                uploadedAdImagePublicUrl = thumbData.publicUrl;
                uploadedAdImageHash = thumbData.imageHash || '';
            }
            if (videoData && videoData.publicUrl) {
                uploadedAdVideoUrl = videoData.publicUrl;
                uploadedAdVideoId = videoData.videoId || '';
                document.getElementById('camp-image-url').value = videoData.publicUrl;
                updateAdPreview();
            }
            if (statusEl) {
                statusEl.style.color = videoData?.videoId ? '#059669' : '#d97706';
                statusEl.innerText = videoData?.videoId
                    ? '✅ Video & cover thumbnail uploaded to Meta!'
                    : '✅ Video saved locally (will sync to Meta on publish).';
            }
        } catch (err) {
            console.warn('Video upload note:', err.message);
            if (statusEl) {
                statusEl.style.color = '#ef4444';
                statusEl.innerText = `⚠️ Video upload warning: ${err.message}`;
            }
        }
        return;
    }

    // Standard Image Upload Flow
    uploadedAdMediaType = 'IMAGE';
    uploadedAdVideoId = '';
    uploadedAdVideoUrl = '';
    if (statusEl) {
        statusEl.style.display = 'block';
        statusEl.style.color = '#2563eb';
        statusEl.innerText = '⏳ Uploading image...';
    }

    // Instant local preview via FileReader (works immediately even before network upload)
    const reader = new FileReader();
    reader.onload = function(e) {
        uploadedAdImagePublicUrl = e.target.result;
        updateAdPreview();
    };
    reader.readAsDataURL(file);

    const formData = new FormData();
    formData.append('image', file);
    if (connectedAdAccounts && connectedAdAccounts[0]?.id) {
        formData.append('adAccountId', connectedAdAccounts[0].id);
    }

    try {
        const res = await fetch('/api/ads/upload-image', {
            method: 'POST',
            body: formData
        });
        const data = await res.json();
        if (data.publicUrl) {
            uploadedAdImagePublicUrl = data.publicUrl;
            uploadedAdImageHash = data.imageHash || '';
            document.getElementById('camp-image-url').value = data.publicUrl;
            updateAdPreview();
        }
        if (statusEl) {
            statusEl.style.color = '#059669';
            statusEl.innerText = '✅ Image ready!';
        }
    } catch (err) {
        console.warn('Background upload note:', err.message);
        if (statusEl) statusEl.style.display = 'none';
    }
}

async function saveCampaignDraft() {
    const { valid } = validateCampaignForm();
    if (!valid) {
        return;
    }

    const name = document.getElementById('camp-name').value || 'New Meta Campaign';
    const primaryText = document.getElementById('camp-primary-text').value;
    const headline = document.getElementById('camp-headline').value;
    const description = document.getElementById('camp-description').value;
    const rawUrlField = document.getElementById('camp-image-url').value;
    const isVideoDraft = uploadedAdMediaType === 'VIDEO' || /\.(mp4|mov|m4v|webm)(\?|$)/i.test(rawUrlField || '');
    const imageUrl = uploadedAdImagePublicUrl || (isVideoDraft ? '' : rawUrlField);
    const videoUrl = uploadedAdVideoUrl || (isVideoDraft ? rawUrlField : '');
    const destinationType = document.getElementById('camp-destination').value;
    const placements = document.getElementById('camp-placements').value;
    const rawBudget = Math.round(Number(document.getElementById('camp-budget').value) || 0);
    const dailyBudget = String(Math.max(metaMinDailyBudget, rawBudget));
    const locationsInput = (document.getElementById('camp-locations')?.value || 'India').trim();
    const ageMin = parseInt(document.getElementById('camp-age-min').value) || 18;
    const ageMax = parseInt(document.getElementById('camp-age-max').value) || 65;
    const gender = document.querySelector('input[name="camp-gender"]:checked')?.value || 'ALL';
    const interests = document.getElementById('camp-interests').value;

    const selectedAdAccount = connectedAdAccounts[0]?.id || 'act_primary';
    const primaryPage = connectedPages[0] || null;
    const selectedPage = primaryPage?.id || 'page_primary';
    const instagramActorId = primaryPage?.resolved_instagram_actor_id
        || primaryPage?.instagram_business_account?.id
        || primaryPage?.connected_instagram_account?.id
        || primaryPage?.page_backed_instagram_account?.id
        || null;

    const targeting = {
        age_min: ageMin,
        age_max: ageMax,
        targeting_automation: { advantage_audience: 1 }
    };
    if (placements === 'INSTAGRAM_ONLY') {
        targeting.publisher_platforms = ['instagram'];
    } else if (placements === 'FACEBOOK_ONLY') {
        targeting.publisher_platforms = ['facebook'];
    } else if (placements === 'BOTH') {
        targeting.publisher_platforms = ['facebook', 'instagram'];
    }

    if (selectedLocations.length > 0) {
        const countries = [];
        const regions = [];
        const cities = [];
        const customLocations = [];

        selectedLocations.forEach(loc => {
            if (loc.type === 'country') {
                const cc = String(loc.country_code || loc.metaKey || '').trim().toUpperCase();
                if (cc && !countries.includes(cc)) countries.push(cc);
            } else if (loc.type === 'region' && (loc.metaKey || loc.region_id)) {
                regions.push({ key: String(loc.metaKey || loc.region_id) });
            } else if (loc.type === 'city' && loc.metaKey) {
                cities.push({
                    key: String(loc.metaKey),
                    radius: loc.radiusKm || 40,
                    distance_unit: 'kilometer'
                });
            } else {
                customLocations.push({
                    latitude: loc.lat,
                    longitude: loc.lon,
                    radius: loc.radiusKm || 40,
                    distance_unit: 'kilometer'
                });
            }
        });

        const geoLocs = {};
        if (countries.length > 0) geoLocs.countries = countries;
        if (regions.length > 0) geoLocs.regions = regions;
        if (cities.length > 0) geoLocs.cities = cities;
        if (customLocations.length > 0) geoLocs.custom_locations = customLocations;
        targeting.geo_locations = Object.keys(geoLocs).length > 0 ? geoLocs : { countries: ['IN'] };
    } else {
        targeting.geo_locations = { countries: ['IN'] };
    }

    if (selectedInterestsList.length > 0) {
        const spec = {};
        selectedInterestsList.forEach(item => {
            const rawType = String(item.type || 'interests').trim().toLowerCase();
            const fieldKey = (rawType === 'adinterest' || !rawType) ? 'interests' : rawType;
            if (!spec[fieldKey]) spec[fieldKey] = [];
            spec[fieldKey].push({ id: String(item.id), name: item.name });
        });
        targeting.flexible_spec = [spec];
    }

    if (gender === 'MEN') targeting.genders = [1];
    else if (gender === 'WOMEN') targeting.genders = [2];

    // Meta Schedule & Duration settings
    const startDateVal = document.getElementById('camp-start-date')?.value;
    const startTimeVal = document.getElementById('camp-start-time')?.value || '00:00';
    const durationType = document.querySelector('input[name="camp-duration-type"]:checked')?.value || 'CONTINUOUS';
    const endDateVal = document.getElementById('camp-end-date')?.value;
    const endTimeVal = document.getElementById('camp-end-time')?.value || '23:59';
    const businessHoursOnly = document.getElementById('camp-business-hours')?.checked || false;

    let isoStartTime = null;
    let isoEndTime = null;

    if (startDateVal) {
        try {
            isoStartTime = new Date(`${startDateVal}T${startTimeVal}`).toISOString();
        } catch (e) {
            console.warn('Invalid start date/time');
        }
    }

    if (durationType === 'END_DATE' && endDateVal) {
        try {
            isoEndTime = new Date(`${endDateVal}T${endTimeVal}`).toISOString();
        } catch (e) {
            console.warn('Invalid end date/time');
        }
    }

    // WhatsApp Receiving Number
    const rawWaNumber = document.getElementById('camp-whatsapp-number')?.value || '';
    const cleanWaNumber = rawWaNumber.replace(/[^0-9+]/g, '');

    if (destinationType === 'WHATSAPP' && !cleanWaNumber) {
        alert('Please specify the WhatsApp phone number that will receive incoming messages from this ad.');
        return;
    }

    // Website URL / Direct WhatsApp Link
    const websiteUrl = (document.getElementById('camp-website-url')?.value || '').trim();

    if (['WEBSITE', 'APP_PROMOTION', 'SALES'].includes(destinationType) && !websiteUrl) {
        alert('Please specify the destination website URL or link.');
        return;
    }

    const welcomeMessage = (document.getElementById('camp-welcome-message')?.value || '').trim();
    const prefilledMessage = (document.getElementById('camp-prefilled-message')?.value || '').trim();
    const aiProfileEl = document.getElementById('camp-ai-profile-id');
    const aiProfileId = (aiProfileEl?.value || '').trim();
    const selectedAiProf = aiProfileId ? (aiProfilesCache || []).find(p => p.id === aiProfileId) : null;
    const aiProfileName = selectedAiProf ? selectedAiProf.name : '';

    const campaignPayload = {
        name,
        primaryText,
        headline,
        description,
        aiProfileId,
        aiProfileName,
        mediaType: isVideoDraft ? 'VIDEO' : 'IMAGE',
        imageUrl,
        imageHash: uploadedAdImageHash,
        thumbnailUrl: uploadedAdImagePublicUrl,
        thumbnailHash: uploadedAdImageHash,
        videoUrl,
        videoId: uploadedAdVideoId,
        destinationType,
        whatsappPhoneNumber: cleanWaNumber,
        welcomeMessage,
        prefilledMessage,
        advantageMusic: Boolean(document.getElementById('camp-advantage-music')?.checked),
        websiteUrl: websiteUrl,
        placements,
        dailyBudget,
        startDate: startDateVal,
        startTime: isoStartTime,
        durationType,
        endDate: endDateVal,
        endTime: isoEndTime,
        businessHoursOnly,
        adAccountId: selectedAdAccount,
        pageId: selectedPage,
        instagramActorId,
        locations: locationsInput,
        locationDetails: selectedLocations.map(l => ({ ...l })),
        gender,
        targeting
    };

    const saveBtn = document.getElementById('camp-save-draft-btn');
    const prevBtnText = saveBtn ? saveBtn.innerText : '💾 Save Draft';
    if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.innerText = 'Saving...';
    }

    try {
        const isLiveEdit = Boolean(editingLiveCampaignId);
        const isDraftEdit = Boolean(editingCampaignDraftId);
        let endpoint = '/api/ads/campaigns/draft';
        let method = 'POST';

        if (isLiveEdit) {
            endpoint = `/api/ads/campaigns/${encodeURIComponent(editingLiveCampaignId)}/live`;
            method = 'PUT';
            if (window._editingLiveMetaRefs) {
                campaignPayload.adSetId = window._editingLiveMetaRefs.adSetId;
                campaignPayload.adId = window._editingLiveMetaRefs.adId;
                campaignPayload.pageId = window._editingLiveMetaRefs.pageId || campaignPayload.pageId;
            }
        } else if (isDraftEdit) {
            endpoint = `/api/ads/campaigns/${encodeURIComponent(editingCampaignDraftId)}`;
            method = 'PUT';
        }

        const res = await fetch(endpoint, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(campaignPayload)
        });
        const data = await res.json();
        if (data.success) {
            editingCampaignDraftId = null;
            editingLiveCampaignId = null;
            window._editingLiveMetaRefs = null;
            closeCampaignModal();
            fetchAdCampaigns();
            alert(isLiveEdit
                ? 'Live Meta campaign updated successfully!'
                : (isDraftEdit
                    ? 'Campaign draft updated successfully! Remember to review and click "Approve" before publishing.'
                    : 'Campaign draft saved successfully! Remember to review and click "Approve" before publishing.'));
        } else {
            alert('Failed to save campaign: ' + data.error);
        }
    } catch (err) {
        alert('Error saving campaign: ' + err.message);
    } finally {
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.innerText = prevBtnText;
        }
    }
}

async function approveCampaign(id, btn) {
    if (!id) return;
    let shouldProceed = true;
    try {
        if (typeof window.confirm === 'function') {
            shouldProceed = window.confirm('Are you sure you want to approve this campaign for publishing to Meta?');
        }
    } catch (e) {
        shouldProceed = true;
    }
    if (!shouldProceed) return;

    if (btn) {
        btn.disabled = true;
        btn.innerText = 'Approving...';
    }

    try {
        const safeId = encodeURIComponent(String(id).trim());
        const res = await fetch(`/api/ads/campaigns/${safeId}/approve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ approvedBy: 'Admin' })
        });
        const data = await res.json();
        if (data.success) {
            await fetchAdCampaigns();
        } else {
            alert('Approval failed: ' + (data.error || 'Server error'));
            if (btn) {
                btn.disabled = false;
                btn.innerText = '✅ Approve';
            }
        }
    } catch (err) {
        alert('Approval error: ' + err.message);
        if (btn) {
            btn.disabled = false;
            btn.innerText = '✅ Approve';
        }
    }
}

async function publishCampaign(id, btn) {
    if (!id) return;
    let shouldProceed = true;
    try {
        if (typeof window.confirm === 'function') {
            shouldProceed = window.confirm('Publish this approved campaign to Meta Marketing API?');
        }
    } catch (e) {
        shouldProceed = true;
    }
    if (!shouldProceed) return;

    if (btn) {
        btn.disabled = true;
        btn.innerText = 'Publishing...';
    }

    try {
        const safeId = encodeURIComponent(String(id).trim());
        const res = await fetch(`/api/ads/campaigns/${safeId}/publish`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
            alert('Campaign published to Meta! Current delivery status is PAUSED until explicitly activated.');
            await fetchAdCampaigns();
        } else {
            alert('Meta Publish Failed: ' + (data.error || 'Unknown error'));
            if (btn) {
                btn.disabled = false;
                btn.innerText = '🚀 Publish to Meta';
            }
        }
    } catch (err) {
        alert('Publish error: ' + err.message);
        if (btn) {
            btn.disabled = false;
            btn.innerText = '🚀 Publish to Meta';
        }
    }
}

async function toggleCampaignStatus(id, newStatus, btn) {
    if (!id) return;
    if (btn) {
        btn.disabled = true;
        btn.innerText = 'Updating...';
    }
    try {
        const safeId = encodeURIComponent(String(id).trim());
        const res = await fetch(`/api/ads/campaigns/${safeId}/status`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: newStatus })
        });
        const data = await res.json();
        if (data.success) {
            await fetchAdCampaigns();
        } else {
            alert('Status update failed: ' + (data.error || 'Server error'));
            if (btn) {
                btn.disabled = false;
                btn.innerText = newStatus === 'ACTIVE' ? 'Resume' : 'Pause';
            }
        }
    } catch (err) {
        alert('Status error: ' + err.message);
        if (btn) {
            btn.disabled = false;
            btn.innerText = newStatus === 'ACTIVE' ? 'Resume' : 'Pause';
        }
    }
}

function closeAdPreviewModal() {
    const modal = document.getElementById('ad-preview-modal');
    if (modal) modal.style.display = 'none';
}

function formatCtaLabel(cta) {
    const raw = String(cta || '').toUpperCase();
    if (!raw) return 'Learn More';
    if (raw.includes('WHATSAPP')) return '💬 Send WhatsApp Message';
    return raw.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
}

function switchModalAdPlacement(prefix, placement) {
    const valid = ['fb_feed', 'ig_feed', 'stories', 'reels'];
    const active = valid.includes(placement) ? placement : 'fb_feed';
    valid.forEach(p => {
        const btn = document.getElementById(`${prefix}-btn-${p}`);
        const pane = document.getElementById(`${prefix}-pane-${p}`);
        if (btn) {
            const isSel = p === active;
            btn.style.background = isSel ? '#2563eb' : 'var(--bg-surface)';
            btn.style.color = isSel ? '#ffffff' : 'var(--text-secondary)';
            btn.style.borderColor = isSel ? '#2563eb' : 'var(--border-color)';
        }
        if (pane) pane.style.display = (p === active) ? 'block' : 'none';
    });
}
window.switchModalAdPlacement = switchModalAdPlacement;

function buildMetaPlacementPreviewCardHtml({ prefix, brandName, primaryText, headline, description, mediaUrl, isVideo, ctaLabel, ctaBg }) {
    const safeBrand = escapeHtmlSafe(brandName || appBrandName || 'Your Brand');
    const safePrimary = escapeHtmlSafe(primaryText || '');
    const safeHeadline = escapeHtmlSafe(headline || safeBrand);
    const safeDesc = escapeHtmlSafe(description || '');
    const safeCta = escapeHtmlSafe(ctaLabel || 'Send Message');
    const btnBg = ctaBg || '#00a884';

    const feedMedia = mediaUrl
        ? (isVideo
            ? `<video src="${escapeHtmlSafe(mediaUrl)}" controls playsinline style="width: 100%; max-height: 360px; background: #000; display: block;"></video>`
            : `<a href="${escapeHtmlSafe(mediaUrl)}" target="_blank" rel="noopener" title="Open full poster in new tab"><img src="${escapeHtmlSafe(mediaUrl)}" alt="Ad Poster" style="width: 100%; max-height: 360px; object-fit: contain; background: #0f172a; display: block; margin: 0 auto;" onerror="this.parentElement.innerHTML='<div style=\\'padding:2rem;color:#94a3b8;font-size:0.84rem;\\'>Poster preview unavailable</div>'"></a>`)
        : `<div style="padding: 2rem; text-align: center; background: var(--bg-surface); color: var(--text-secondary); font-size: 0.85rem;">No poster media attached.</div>`;

    const verticalMedia = mediaUrl
        ? (isVideo
            ? `<video src="${escapeHtmlSafe(mediaUrl)}" autoplay loop muted playsinline style="width: 100%; height: 100%; object-fit: cover; display: block;"></video>`
            : `<img src="${escapeHtmlSafe(mediaUrl)}" style="width: 100%; height: 100%; object-fit: cover; display: block;" />`)
        : `<div style="color: rgba(255,255,255,0.7); font-size: 0.85rem;">9:16 Creative</div>`;

    const tabBtn = (p, label, isDefault) => `<button type="button" id="${prefix}-btn-${p}" onclick="switchModalAdPlacement('${prefix}', '${p}')" style="flex: 1; padding: 5px 8px; font-size: 0.72rem; font-weight: 700; border: 1px solid ${isDefault ? '#2563eb' : 'var(--border-color)'}; border-radius: 6px; cursor: pointer; background: ${isDefault ? '#2563eb' : 'var(--bg-surface)'}; color: ${isDefault ? '#ffffff' : 'var(--text-secondary)'}; white-space: nowrap;">${label}</button>`;

    return `
        <div style="display: flex; gap: 6px; margin-bottom: 4px; overflow-x: auto;">
            ${tabBtn('fb_feed', 'FB Feed', true)}
            ${tabBtn('ig_feed', 'IG Feed', false)}
            ${tabBtn('stories', 'Stories', false)}
            ${tabBtn('reels', 'Reels', false)}
        </div>
        <div id="${prefix}-pane-fb_feed" style="display: block;">
            ${safePrimary ? `<div style="font-size: 0.86rem; color: var(--text-primary); line-height: 1.45; white-space: pre-wrap; margin-bottom: 8px;">${safePrimary}</div>` : ''}
            <div style="border-radius: 10px; overflow: hidden; border: 1px solid var(--border-color); background: #0f172a;">${feedMedia}</div>
            <div style="margin-top: 8px; display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 10px; background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: 8px;">
                <div style="min-width: 0; flex: 1;">
                    <div style="font-size: 0.85rem; font-weight: 700; color: var(--text-primary);">${safeHeadline}</div>
                    ${safeDesc ? `<div style="font-size: 0.75rem; color: var(--text-secondary); margin-top: 2px;">${safeDesc}</div>` : ''}
                </div>
                <span style="font-size: 0.76rem; font-weight: 700; padding: 5px 10px; border-radius: 6px; background: ${btnBg}; color: #fff; white-space: nowrap;">${safeCta}</span>
            </div>
        </div>
        <div id="${prefix}-pane-ig_feed" style="display: none; border: 1px solid var(--border-color); border-radius: 10px; overflow: hidden; background: #ffffff; color: #111;">
            <div style="padding: 9px 12px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #f3f4f6;">
                <div style="display: flex; align-items: center; gap: 8px;">
                    <img src="/icon-192.png?v=5" alt="IG" style="width: 30px; height: 30px; border-radius: 50%; object-fit: cover; border: 2px solid #e1306c;">
                    <div>
                        <div style="font-weight: 700; font-size: 0.82rem;">${safeBrand}</div>
                        <div style="font-size: 0.68rem; color: #6b7280;">Sponsored</div>
                    </div>
                </div>
                <span style="color: #6b7280;">•••</span>
            </div>
            <div style="background: #0f172a;">${feedMedia}</div>
            <div style="background: ${btnBg}; color: #fff; padding: 8px 12px; display: flex; justify-content: space-between; font-size: 0.8rem; font-weight: 700;">
                <span>${safeCta}</span><span>›</span>
            </div>
            <div style="padding: 8px 12px; display: flex; justify-content: space-between; font-size: 1rem;">
                <div style="display: flex; gap: 12px;"><span>♡</span><span>💬</span><span>➤</span></div><span>🔖</span>
            </div>
            ${safePrimary ? `<div style="padding: 0 12px 10px 12px; font-size: 0.8rem; line-height: 1.4; white-space: pre-wrap;"><strong style="margin-right: 4px;">${safeBrand}</strong>${safePrimary}</div>` : ''}
        </div>
        <div id="${prefix}-pane-stories" style="display: none;">
            <div style="position: relative; width: 100%; max-width: 260px; height: 420px; margin: 4px auto; border-radius: 14px; overflow: hidden; background: #111827; box-shadow: 0 6px 18px rgba(0,0,0,0.22); display: flex; align-items: center; justify-content: center;">
                ${verticalMedia}
                <div style="position: absolute; top: 0; left: 0; right: 0; padding: 8px 10px; background: linear-gradient(to bottom, rgba(0,0,0,0.65), transparent);">
                    <div style="display: flex; gap: 4px; margin-bottom: 8px;"><div style="flex: 1; height: 2.5px; background: #fff; border-radius: 2px;"></div><div style="flex: 1; height: 2.5px; background: rgba(255,255,255,0.35); border-radius: 2px;"></div></div>
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <img src="/icon-192.png?v=5" alt="Story" style="width: 28px; height: 28px; border-radius: 50%; object-fit: cover; border: 1.5px solid #fff;">
                        <div><div style="font-size: 0.78rem; font-weight: 700; color: #fff;">${safeBrand}</div><div style="font-size: 0.65rem; color: rgba(255,255,255,0.85);">Sponsored</div></div>
                    </div>
                </div>
                <div style="position: absolute; bottom: 0; left: 0; right: 0; padding: 14px 12px; background: linear-gradient(to top, rgba(0,0,0,0.8), transparent); display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center;">
                    ${safePrimary ? `<div style="font-size: 0.74rem; color: #fff; line-height: 1.3; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;">${safePrimary}</div>` : ''}
                    <div style="background: #fff; color: #111827; padding: 7px 16px; border-radius: 999px; font-size: 0.78rem; font-weight: 800;">^ ${safeCta}</div>
                </div>
            </div>
        </div>
        <div id="${prefix}-pane-reels" style="display: none;">
            <div style="position: relative; width: 100%; max-width: 260px; height: 420px; margin: 4px auto; border-radius: 14px; overflow: hidden; background: #0f172a; box-shadow: 0 6px 18px rgba(0,0,0,0.25); display: flex; align-items: center; justify-content: center;">
                ${verticalMedia}
                <div style="position: absolute; top: 10px; left: 12px; right: 12px; display: flex; justify-content: space-between; color: #fff; font-weight: 800; font-size: 0.85rem;"><span>Reels</span><span>📷</span></div>
                <div style="position: absolute; right: 10px; bottom: 72px; display: flex; flex-direction: column; align-items: center; gap: 12px; color: #fff; font-size: 1rem;"><span>🤍</span><span>💬</span><span>➤</span><span>⋮</span></div>
                <div style="position: absolute; bottom: 0; left: 0; right: 0; padding: 12px; background: linear-gradient(to top, rgba(0,0,0,0.88), transparent); color: #fff;">
                    <div style="display: flex; align-items: center; gap: 7px; margin-bottom: 5px;">
                        <img src="/icon-192.png?v=5" alt="Reel" style="width: 24px; height: 24px; border-radius: 50%; object-fit: cover; border: 1px solid #fff;">
                        <span style="font-size: 0.78rem; font-weight: 700;">${safeBrand}</span>
                        <span style="font-size: 0.65rem; background: rgba(255,255,255,0.2); padding: 1px 6px; border-radius: 4px;">Sponsored</span>
                    </div>
                    ${safePrimary ? `<div style="font-size: 0.72rem; opacity: 0.92; margin-bottom: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 195px;">${safePrimary}</div>` : ''}
                    <div style="background: ${btnBg}; color: #fff; padding: 6px 10px; border-radius: 6px; font-size: 0.76rem; font-weight: 700; display: flex; justify-content: space-between;"><span>${safeCta}</span><span>›</span></div>
                </div>
            </div>
        </div>
    `;
}

async function viewCampaignDetails(id) {
    if (!id) return;
    const modal = document.getElementById('ad-preview-modal');
    const titleEl = document.getElementById('ad-preview-modal-title');
    const subEl = document.getElementById('ad-preview-modal-subtitle');
    const bodyEl = document.getElementById('ad-preview-modal-body');
    const refreshBtn = document.getElementById('ad-preview-refresh-btn');

    const cachedCamp = (allCampaignsCache || []).find(c => String(c.meta_campaign_id || c.id) === String(id));
    if (titleEl) titleEl.innerText = `🖼️ ${cachedCamp?.name || 'Ad Poster & Details'}`;
    if (subEl) subEl.innerText = cachedCamp?.meta_campaign_id ? `Meta Campaign ID: ${cachedCamp.meta_campaign_id}` : `Campaign ID: ${id}`;
    if (bodyEl) bodyEl.innerHTML = `<div style="text-align:center;padding:2.5rem;color:var(--text-secondary);">Loading ad poster & campaign details from Meta...</div>`;
    if (modal) modal.style.display = 'flex';
    if (refreshBtn) refreshBtn.onclick = () => viewCampaignDetails(id);

    try {
        const safeId = encodeURIComponent(String(id).trim());
        const res = await fetch(`/api/ads/campaigns/${safeId}/details`);
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'Failed to load campaign details');

        const camp = data.campaign || {};
        if (titleEl) titleEl.innerText = `🖼️ ${camp.name || 'Ad Poster & Details'}`;
        if (subEl) {
            const budgetLabel = Number(camp.dailyBudget) > 0 ? `₹${camp.dailyBudget}/day` : 'Account Budget';
            subEl.innerText = `${camp.status || 'PAUSED'} · ${budgetLabel} · ID: ${camp.metaCampaignId || camp.id}`;
        }

        const ads = Array.isArray(camp.ads) ? camp.ads : [];
        const brandName = (connectedPages && connectedPages[0]?.name) || appBrandName || 'Your Brand';
        const adsHtml = ads.length > 0 ? ads.map((ad, idx) => {
            const imgSrc = ad.imageUrl || ad.thumbnailUrl || '';
            const vidSrc = ad.videoUrl || '';
            const isVideo = Boolean(vidSrc);
            const mediaUrl = vidSrc || imgSrc;
            const ctaLabel = formatCtaLabel(ad.ctaType);
            const ctaBg = String(ad.ctaType || '').includes('WHATSAPP') ? '#00a884' : '#1877f2';
            const previewCardHtml = buildMetaPlacementPreviewCardHtml({
                prefix: `view-ad-${idx}`,
                brandName,
                primaryText: ad.primaryText || '',
                headline: ad.headline || camp.name || 'Sponsored Ad',
                description: ad.description || '',
                mediaUrl,
                isVideo,
                ctaLabel,
                ctaBg
            });

            return `
                <div style="border: 1px solid var(--border-color); border-radius: 12px; background: var(--bg-primary); padding: 12px; display: flex; flex-direction: column; gap: 10px; margin-bottom: 12px;">
                    <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;">
                        <span style="font-size: 0.78rem; font-weight: 700; color: var(--text-primary);">Ad #${idx + 1}: ${escapeHtmlSafe(ad.adName || 'Ad Creative')}${ad.isVideo ? ' (Video)' : ''}</span>
                        <span style="font-size: 0.7rem; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: rgba(59,130,246,0.12); color: #2563eb;">${escapeHtmlSafe(ad.adStatus || camp.status || 'PAUSED')}</span>
                    </div>
                    ${previewCardHtml}
                </div>
            `;
        }).join('') : `<div style="padding: 1.5rem; text-align: center; background: var(--bg-primary); border: 1px dashed var(--border-color); border-radius: 10px; color: var(--text-secondary); font-size: 0.86rem; margin-bottom: 12px;">No ad creative / poster found inside this campaign yet.</div>`;

        const t = camp.targeting || {};
        const locs = Array.isArray(t.locations) && t.locations.length ? t.locations.join(', ') : 'India / Broad';
        const ints = Array.isArray(t.interests) && t.interests.length ? t.interests.join(', ') : 'All / Advantage+';
        const startStr = camp.startTime ? new Date(camp.startTime).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Immediately';

        const waConvHtml = (camp.welcomeMessage || camp.prefilledMessage) ? `
            <div style="border: 1px solid var(--border-color); border-radius: 12px; background: var(--bg-primary); padding: 12px; margin-bottom: 12px;">
                <div style="font-size: 0.74rem; font-weight: 800; text-transform: uppercase; letter-spacing: 0.04em; color: #059669; margin-bottom: 8px;">💬 WhatsApp Conversations</div>
                ${camp.welcomeMessage ? `<div style="font-size: 0.82rem; margin-bottom: 6px;"><strong>Welcome Message:</strong> ${escapeHtmlSafe(camp.welcomeMessage)}</div>` : ''}
                ${camp.prefilledMessage ? `<div style="font-size: 0.82rem;"><strong>Pre-filled Customer Message:</strong> ${escapeHtmlSafe(camp.prefilledMessage)}</div>` : ''}
            </div>
        ` : '';

        bodyEl.innerHTML = `
            ${adsHtml}
            ${waConvHtml}
            <div style="border: 1px solid var(--border-color); border-radius: 12px; background: var(--bg-primary); padding: 12px;">
                <div style="font-size: 0.74rem; font-weight: 800; text-transform: uppercase; letter-spacing: 0.04em; color: var(--text-secondary); margin-bottom: 8px;">What You Are Running</div>
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 8px; font-size: 0.82rem;">
                    <div style="background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: 8px; padding: 8px 10px;">
                        <div style="font-size: 0.7rem; color: var(--text-secondary); font-weight: 600;">Objective</div>
                        <div style="font-weight: 700; margin-top: 2px;">${escapeHtmlSafe(camp.objective || 'Meta Campaign')}</div>
                    </div>
                    <div style="background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: 8px; padding: 8px 10px;">
                        <div style="font-size: 0.7rem; color: var(--text-secondary); font-weight: 600;">Daily Budget</div>
                        <div style="font-weight: 700; margin-top: 2px;">${Number(camp.dailyBudget) > 0 ? `₹${camp.dailyBudget}/day` : 'Account Budget'}</div>
                    </div>
                    <div style="background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: 8px; padding: 8px 10px;">
                        <div style="font-size: 0.7rem; color: var(--text-secondary); font-weight: 600;">Locations</div>
                        <div style="font-weight: 700; margin-top: 2px;">${escapeHtmlSafe(locs)}</div>
                    </div>
                    <div style="background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: 8px; padding: 8px 10px;">
                        <div style="font-size: 0.7rem; color: var(--text-secondary); font-weight: 600;">Age &amp; Gender</div>
                        <div style="font-weight: 700; margin-top: 2px;">${escapeHtmlSafe(`${t.ageMin || 18}–${t.ageMax || 65}+ · ${t.genders || 'All'}`)}</div>
                    </div>
                    <div style="background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: 8px; padding: 8px 10px;">
                        <div style="font-size: 0.7rem; color: var(--text-secondary); font-weight: 600;">Started</div>
                        <div style="font-weight: 700; margin-top: 2px;">${escapeHtmlSafe(startStr)}</div>
                    </div>
                    <div style="background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: 8px; padding: 8px 10px;">
                        <div style="font-size: 0.7rem; color: var(--text-secondary); font-weight: 600;">Interests</div>
                        <div style="font-weight: 700; margin-top: 2px;">${escapeHtmlSafe(ints)}</div>
                    </div>
                </div>
            </div>
        `;
    } catch (err) {
        console.error('Error loading campaign poster/details:', err);
        bodyEl.innerHTML = `<div style="text-align:center;padding:2rem;color:#ef4444;font-weight:600;">⚠️ ${escapeHtmlSafe(err.message || 'Could not load ad poster from Meta.')}</div>`;
    }
}

function closeInsightsModal() {
    const modal = document.getElementById('insights-modal');
    if (modal) modal.style.display = 'none';
}

function buildInsightsSparklineSvg(values = [], strokeColor = '#3b82f6') {
    const nums = Array.isArray(values) ? values.map(v => Number(v) || 0) : [];
    if (nums.length < 2) {
        return `<svg viewBox="0 0 80 28" style="width:76px;height:28px;flex-shrink:0;"><line x1="2" y1="22" x2="78" y2="22" stroke="${strokeColor}" stroke-width="2" stroke-opacity="0.35" stroke-dasharray="3 3"/></svg>`;
    }
    const min = Math.min(...nums);
    const max = Math.max(...nums);
    const span = max - min || 1;
    const pts = nums.map((v, i) => {
        const x = 3 + (i / (nums.length - 1)) * 74;
        const y = 24 - ((v - min) / span) * 18;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    return `<svg viewBox="0 0 80 28" style="width:76px;height:28px;flex-shrink:0;overflow:visible;"><polyline fill="none" stroke="${strokeColor}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${pts}"/></svg>`;
}

async function viewCampaignInsights(id, datePreset = 'maximum') {
    if (!id) return;
    const modal = document.getElementById('insights-modal');
    const titleEl = document.getElementById('insights-modal-title');
    const subtitleEl = document.getElementById('insights-modal-subtitle');
    const bodyEl = document.getElementById('insights-modal-body');
    const refreshBtn = document.getElementById('insights-refresh-btn');

    const cachedCamp = (allCampaignsCache || []).find(c => String(c.meta_campaign_id || c.id) === String(id));
    const campName = cachedCamp?.name || 'Meta Campaign';
    const campThumb = cachedCamp?.imageUrl || cachedCamp?.thumbnailUrl || '';
    const campBudget = Number(cachedCamp?.dailyBudget || cachedCamp?.budget || 0);

    const presetLabels = {
        last_30d: 'Last 30 days performance',
        maximum: 'Maximum (Lifetime) performance',
        today: "Today's performance"
    };

    if (titleEl) titleEl.innerText = `📊 ${campName}`;
    if (subtitleEl) subtitleEl.innerText = presetLabels[datePreset] || 'Campaign performance';
    if (bodyEl) bodyEl.innerHTML = `<div style="text-align:center;padding:2rem;color:var(--text-secondary);">Fetching live Meta insights...</div>`;
    if (modal) modal.style.display = 'flex';
    if (refreshBtn) refreshBtn.onclick = () => viewCampaignInsights(id, datePreset);

    try {
        const safeId = encodeURIComponent(String(id).trim());
        const res = await fetch(`/api/ads/campaigns/${safeId}/insights?datePreset=${encodeURIComponent(datePreset)}`);
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to load insights');

        const ins = data.metaInsights || {};
        const spendNum = Number(ins.spend || 0);
        const spend = spendNum.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const impressionsNum = Number(ins.impressions || 0);
        const impressions = impressionsNum.toLocaleString();
        const reachNum = Number(ins.reach || 0);
        const reach = reachNum.toLocaleString();
        const clicksNum = Number(ins.clicks || 0);
        const clicks = clicksNum.toLocaleString();
        const cpc = Number(ins.cpc || (clicksNum > 0 ? spendNum / clicksNum : 0)).toFixed(2);

        const msgAction = Array.isArray(ins.actions)
            ? ins.actions.find(a => a.action_type === 'onsite_conversion.messaging_conversation_started_7d')
            : null;
        const conversationsNum = Number(msgAction?.value || data.attributedLeadsCount || 0);
        const conversations = conversationsNum.toLocaleString();

        const msgCostObj = Array.isArray(ins.cost_per_action_type)
            ? ins.cost_per_action_type.find(a => a.action_type === 'onsite_conversion.messaging_conversation_started_7d')
            : null;
        const costPerConvNum = msgCostObj?.value
            ? Number(msgCostObj.value)
            : (conversationsNum > 0 ? spendNum / conversationsNum : 0);
        const costPerConv = costPerConvNum > 0 ? `₹${costPerConvNum.toFixed(2)}` : '—';

        const frequencyVal = ins.frequency
            ? Number(ins.frequency).toFixed(1)
            : (reachNum > 0 ? (impressionsNum / reachNum).toFixed(1) : '0.0');

        const dailyBudgetVal = Number(data.dailyBudget || campBudget || 0);
        const budgetLabel = dailyBudgetVal > 0 ? `Budget: ₹${dailyBudgetVal.toFixed(2)}` : 'Results';

        // Build daily sparkline series
        const daily = Array.isArray(ins.daily_series) ? ins.daily_series : [];
        const convSeries = daily.map(d => {
            const a = Array.isArray(d.actions)
                ? d.actions.find(x => x.action_type === 'onsite_conversion.messaging_conversation_started_7d')
                : null;
            return Number(a?.value || 0);
        });
        const costConvSeries = daily.map(d => {
            const c = Array.isArray(d.cost_per_action_type)
                ? d.cost_per_action_type.find(x => x.action_type === 'onsite_conversion.messaging_conversation_started_7d')
                : null;
            if (c?.value) return Number(c.value);
            const a = Array.isArray(d.actions)
                ? d.actions.find(x => x.action_type === 'onsite_conversion.messaging_conversation_started_7d')
                : null;
            const v = Number(a?.value || 0);
            return v > 0 ? Number(d.spend || 0) / v : 0;
        });
        const spendSeries = daily.map(d => Number(d.spend || 0));

        const safeJsId = String(id).replace(/'/g, "\\'");
        const tabBtn = (preset, label) => {
            const active = datePreset === preset;
            return `<button type="button" onclick="viewCampaignInsights('${safeJsId}', '${preset}')" style="flex:1;padding:7px 10px;border:none;border-radius:8px;font-size:0.8rem;font-weight:700;cursor:pointer;transition:all 0.15s;background:${active ? '#2563eb' : 'transparent'};color:${active ? '#ffffff' : 'var(--text-secondary)'};">${label}</button>`;
        };

        const isZero = impressionsNum === 0 && spendNum === 0;

        bodyEl.innerHTML = `
            <!-- Date Preset Tabs (Meta Ads Manager style) -->
            <div style="display:flex;gap:4px;background:var(--bg-primary);border:1px solid var(--border-color);border-radius:10px;padding:4px;margin-bottom:12px;">
                ${tabBtn('last_30d', '30 days')}
                ${tabBtn('maximum', 'Maximum')}
                ${tabBtn('today', 'Today')}
            </div>

            <!-- Results 2-Column Grid -->
            <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;">
                <div style="padding:12px;border-radius:10px;background:var(--bg-primary);border:1px solid var(--border-color);display:flex;flex-direction:column;justify-content:space-between;gap:8px;">
                    <div style="font-size:0.75rem;font-weight:600;color:var(--text-secondary);line-height:1.3;">Messaging conversations started</div>
                    <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:8px;">
                        <div style="font-size:1.45rem;font-weight:800;color:var(--text-primary);line-height:1;">${conversations}</div>
                        ${buildInsightsSparklineSvg(convSeries, '#2563eb')}
                    </div>
                </div>

                <div style="padding:12px;border-radius:10px;background:var(--bg-primary);border:1px solid var(--border-color);display:flex;flex-direction:column;justify-content:space-between;gap:8px;">
                    <div style="font-size:0.75rem;font-weight:600;color:var(--text-secondary);line-height:1.3;">Reach</div>
                    <div style="font-size:1.45rem;font-weight:800;color:var(--text-primary);line-height:1;">${reach}</div>
                </div>

                <div style="padding:12px;border-radius:10px;background:var(--bg-primary);border:1px solid var(--border-color);display:flex;flex-direction:column;justify-content:space-between;gap:8px;">
                    <div style="font-size:0.75rem;font-weight:600;color:var(--text-secondary);line-height:1.3;">Cost per Messaging conversation started</div>
                    <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:8px;">
                        <div style="font-size:1.35rem;font-weight:800;color:var(--text-primary);line-height:1;">${costPerConv}</div>
                        ${buildInsightsSparklineSvg(costConvSeries, '#0ea5e9')}
                    </div>
                </div>

                <div style="padding:12px;border-radius:10px;background:var(--bg-primary);border:1px solid var(--border-color);display:flex;flex-direction:column;justify-content:space-between;gap:8px;">
                    <div style="font-size:0.75rem;font-weight:600;color:var(--text-secondary);line-height:1.3;">Impressions</div>
                    <div style="font-size:1.45rem;font-weight:800;color:var(--text-primary);line-height:1;">${impressions}</div>
                </div>

                <div style="padding:12px;border-radius:10px;background:var(--bg-primary);border:1px solid var(--border-color);display:flex;flex-direction:column;justify-content:space-between;gap:8px;">
                    <div style="font-size:0.75rem;font-weight:600;color:var(--text-secondary);line-height:1.3;">Spent · <span style="color:#2563eb;">${budgetLabel}</span></div>
                    <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:8px;">
                        <div style="font-size:1.35rem;font-weight:800;color:var(--text-primary);line-height:1;">₹${spend}</div>
                        ${buildInsightsSparklineSvg(spendSeries, '#10b981')}
                    </div>
                </div>

                <div style="padding:12px;border-radius:10px;background:var(--bg-primary);border:1px solid var(--border-color);display:flex;flex-direction:column;justify-content:space-between;gap:4px;">
                    <div style="font-size:0.75rem;font-weight:600;color:var(--text-secondary);line-height:1.3;">Clicks (All ad taps)</div>
                    <div style="display:flex;align-items:baseline;justify-content:space-between;gap:6px;">
                        <div style="font-size:1.35rem;font-weight:800;color:var(--text-primary);line-height:1;">${clicks}</div>
                        <span style="font-size:0.72rem;font-weight:700;color:var(--text-secondary);">₹${cpc}/tap</span>
                    </div>
                    <div style="font-size:0.68rem;color:var(--text-secondary);">Includes image, profile &amp; CTA taps</div>
                </div>
            </div>

            <!-- Ad Creative Insights (Frequency) -->
            <div style="margin-top:10px;padding:10px 12px;border-radius:10px;background:var(--bg-primary);border:1px solid var(--border-color);display:flex;align-items:center;justify-content:space-between;gap:10px;">
                <div style="display:flex;align-items:center;gap:10px;min-width:0;">
                    ${campThumb ? `<img src="${escapeHtmlSafe(campThumb)}" alt="Creative" style="width:36px;height:36px;border-radius:6px;object-fit:cover;border:1px solid var(--border-color);flex-shrink:0;" onerror="this.style.display='none'">` : ''}
                    <div style="min-width:0;">
                        <div style="font-size:0.82rem;font-weight:700;color:var(--text-primary);">Ad creative insights</div>
                        <div style="font-size:0.72rem;color:var(--text-secondary);">Frequency for this ad (avg. times each person saw it)</div>
                    </div>
                </div>
                <span style="font-size:0.9rem;font-weight:800;background:#dbeafe;color:#1e40af;padding:4px 10px;border-radius:8px;white-space:nowrap;">${frequencyVal}</span>
            </div>

            ${isZero ? `<div style="margin-top:10px;padding:10px 12px;border-radius:6px;background:var(--bg-primary);border:1px solid var(--border-color);font-size:0.78rem;color:var(--text-secondary);">ℹ️ <b>No delivery yet:</b> New campaigns take 15–30 minutes after going ACTIVE for Meta to start reporting impressions and spend.</div>` : ''}
        `;
    } catch (err) {
        if (bodyEl) bodyEl.innerHTML = `<div style="color:#ef4444;padding:1rem;text-align:center;">Failed to fetch insights: ${err.message}</div>`;
    }
}

async function deleteCampaignDraft(id, btn) {
    if (!id) return;
    let shouldProceed = true;
    try {
        if (typeof window.confirm === 'function') {
            shouldProceed = window.confirm('Are you sure you want to delete this draft campaign? This cannot be undone.');
        }
    } catch (e) {
        shouldProceed = true;
    }
    if (!shouldProceed) return;

    if (btn) {
        btn.disabled = true;
        btn.innerText = 'Deleting...';
    }

    try {
        const safeId = encodeURIComponent(String(id).trim());
        const res = await fetch(`/api/ads/campaigns/${safeId}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            await fetchAdCampaigns();
        } else {
            alert('Failed to delete draft: ' + (data.error || 'Unknown error'));
            if (btn) {
                btn.disabled = false;
                btn.innerText = '🗑️ Delete';
            }
        }
    } catch (e) {
        alert('Failed to delete draft: ' + e.message);
        if (btn) {
            btn.disabled = false;
            btn.innerText = '🗑️ Delete';
        }
    }
}

// Explicit Global Window Attachments for inline HTML event handlers
window.switchMainPanel = switchMainPanel;
window.toggleAdsPanel = toggleAdsPanel;
// --- Export Leads to Real Excel (.xlsx) with Perfect Formatting & Auto-Fit Column Widths ---
function closeExportExcelModal() {
    const modal = document.getElementById('export-excel-modal');
    if (modal) modal.style.display = 'none';
}

async function openExportExcelModal() {
    const modal = document.getElementById('export-excel-modal');
    const optionsEl = document.getElementById('export-excel-options');
    if (!modal || !optionsEl) return;

    optionsEl.innerHTML = `<div style="text-align:center;padding:1.5rem;color:var(--text-secondary);">Loading AI training profiles...</div>`;
    modal.style.display = 'flex';

    let profiles = [];
    try {
        const res = await fetch('/api/admin/ai-profiles');
        const data = await res.json();
        if (data.success && Array.isArray(data.profiles)) {
            profiles = data.profiles;
        }
    } catch (e) {
        profiles = aiProfilesCache || [];
    }

    let html = `
        <button onclick="exportLeadsToExcel('ALL', 'All Leads'); closeExportExcelModal();" style="width:100%;text-align:left;padding:12px 14px;border-radius:8px;border:1px solid var(--border-color);background:var(--bg-primary);color:var(--text-primary);font-weight:700;font-size:0.92rem;cursor:pointer;display:flex;justify-content:space-between;align-items:center;">
            <span>📊 All Leads</span>
            <span style="font-size:0.75rem;opacity:0.7;">${(allLeadsCache || []).length} leads</span>
        </button>
    `;

    profiles.forEach(p => {
        const safeId = String(p.id).replace(/'/g, "\\'");
        const safeName = String(p.name || p.id).replace(/'/g, "\\'");
        const count = (allLeadsCache || []).filter(l => doesLeadMatchProfile(l, p.id, p.name)).length;
        html += `
            <button onclick="exportLeadsToExcel('${safeId}', '${safeName}'); closeExportExcelModal();" style="width:100%;text-align:left;padding:12px 14px;border-radius:8px;border:1px solid var(--border-color);background:var(--bg-primary);color:var(--text-primary);font-weight:700;font-size:0.92rem;cursor:pointer;display:flex;justify-content:space-between;align-items:center;">
                <span>🧠 ${p.name}</span>
                <span style="font-size:0.75rem;opacity:0.7;">${count} leads</span>
            </button>
        `;
    });

    optionsEl.innerHTML = html;
}

function doesLeadMatchProfile(lead, profileId, profileName) {
    if (lead.ai_profile_id && lead.ai_profile_id === profileId) return true;
    const text = `${lead.service_required || ''} ${lead.requirements || ''} ${lead.ai_profile_name || ''}`.toLowerCase();
    if (profileId === 'autorickshaw_ads') {
        return /auto|rickshaw|lightboard|in-auto/.test(text);
    }
    if (profileId === 'website_development') {
        return /website|web dev|ecommerce|e-commerce|landing page/.test(text);
    }
    const keywords = String(profileName || profileId).toLowerCase().split(/[\s_-]+/).filter(w => w.length > 3);
    return keywords.some(kw => text.includes(kw));
}

function exportLeadsToExcel(filterType = 'ALL', filterLabel = 'Customer_Rankings') {
    if (!allLeadsCache || allLeadsCache.length === 0) {
        alert('No leads available to export.');
        return;
    }

    let filteredLeads = [...allLeadsCache];
    if (filterType !== 'ALL') {
        filteredLeads = filteredLeads.filter(l => doesLeadMatchProfile(l, filterType, filterLabel));
    }

    if (filteredLeads.length === 0) {
        alert(`No leads found for "${filterLabel}".`);
        return;
    }

    // Sort leads by ranking / score descending
    const sortedLeads = filteredLeads.sort((a, b) => getLeadScore(b) - getLeadScore(a));

    // Helper to format clean phone number without scientific notation (e.g. +91 94970 34866)
    const formatPhoneNumber = (raw) => {
        if (!raw) return 'N/A';
        const digits = String(raw).replace(/\D/g, '');
        if (digits.length === 12 && digits.startsWith('91')) {
            return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
        } else if (digits.length === 10) {
            return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
        }
        return `+${digits}`;
    };

    const headers = [
        'Rank',
        'Lead Score',
        'Score Tier',
        'Customer Name',
        'Phone Number',
        'Business Type',
        'Service Required',
        'Call Status',
        'Budget',
        'Date Added'
    ];

    const dataRows = sortedLeads.map((lead, index) => {
        const rank = index + 1;
        const score = getLeadScore(lead);
        const meta = getScoreMeta(score);
        const tierLabel = isLeadSpam(lead) ? 'SPAM' : meta.fullLabel;
        const name = lead.customer_name || 'Unknown';
        const phone = formatPhoneNumber(lead.phone_number);
        const business = lead.business_type || 'N/A';
        const service = lead.service_required || 'N/A';
        const callStatus = lead.call_status || (lead.called === true ? 'CALLED' : 'NOT_CALLED');
        const budget = lead.budget || 'N/A';
        const dateAdded = lead.created_at ? new Date(lead.created_at).toLocaleString('en-IN', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: true
        }) : 'N/A';

        return [
            rank,
            score,
            tierLabel,
            name,
            phone,
            business,
            service,
            callStatus,
            budget,
            dateAdded
        ];
    });

    const dateStr = new Date().toISOString().slice(0, 10);
    const brandSlug = String(appBrandName || 'CRM').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'CRM';
    const safePrefix = filterType === 'ALL'
        ? `${brandSlug}_All_Leads`
        : `${brandSlug}_${String(filterLabel || filterType).replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')}`;
    const fileName = `${safePrefix}_${dateStr}.xlsx`;

    // If XLSX library is loaded, generate a real formatted .xlsx workbook
    if (typeof XLSX !== 'undefined') {
        const worksheetData = [headers, ...dataRows];
        const ws = XLSX.utils.aoa_to_sheet(worksheetData);

        // Auto-fit column widths so no text or headers are cut off or squished
        const colWidths = headers.map((header, colIndex) => {
            let maxLen = header.length;
            dataRows.forEach(row => {
                const cellVal = row[colIndex] ? String(row[colIndex]) : '';
                if (cellVal.length > maxLen) {
                    maxLen = cellVal.length;
                }
            });
            // Add comfortable padding of 4 characters to each column
            return { wch: Math.max(maxLen + 4, 12) };
        });
        ws['!cols'] = colWidths;

        // Apply styles: Header styling + Highlight HOT leads in Red
        const range = XLSX.utils.decode_range(ws['!ref']);
        
        // 1. Style Header Row
        for (let C = range.s.c; C <= range.e.c; ++C) {
            const headerAddress = XLSX.utils.encode_cell({ r: 0, c: C });
            if (ws[headerAddress]) {
                ws[headerAddress].s = {
                    font: { bold: true, color: { rgb: "FFFFFF" } },
                    fill: { fgColor: { rgb: "1E293B" } }, // Dark navy header
                    alignment: { horizontal: "center", vertical: "center" }
                };
            }
        }

        // 2. Style Data Rows & Highlight High Score (75+) leads
        for (let R = range.s.r + 1; R <= range.e.r; ++R) {
            const rowIndex = R - 1; // index in dataRows
            const leadData = sortedLeads[rowIndex];
            const isHighScore = Boolean(leadData && getLeadScore(leadData) >= 75 && !isLeadSpam(leadData));

            // Ensure Phone Number column (index 4 / E) is explicitly treated as plain text strings
            const phoneCellAddress = XLSX.utils.encode_cell({ r: R, c: 4 });
            if (ws[phoneCellAddress]) {
                ws[phoneCellAddress].t = 's'; // Force type String
            }

            // Apply styling across the row
            for (let C = range.s.c; C <= range.e.c; ++C) {
                const cellAddress = XLSX.utils.encode_cell({ r: R, c: C });
                if (!ws[cellAddress]) continue;

                if (isHighScore) {
                    // Highlight High Score (75+) leads in clean emerald tint
                    ws[cellAddress].s = {
                        fill: { fgColor: { rgb: "DCFCE7" } },
                        font: { color: { rgb: "15803D" }, bold: (C === 1 || C === 2 || C === 3) },
                        border: {
                            top: { style: "thin", color: { rgb: "86EFAC" } },
                            bottom: { style: "thin", color: { rgb: "86EFAC" } },
                            left: { style: "thin", color: { rgb: "86EFAC" } },
                            right: { style: "thin", color: { rgb: "86EFAC" } }
                        }
                    };
                } else {
                    // Regular clean row borders
                    ws[cellAddress].s = {
                        border: {
                            top: { style: "thin", color: { rgb: "E2E8F0" } },
                            bottom: { style: "thin", color: { rgb: "E2E8F0" } }
                        }
                    };
                }
            }
        }

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Customer Rankings');
        XLSX.writeFile(wb, fileName);
    } else {
        // Fallback to CSV if offline / CDN issue, using tab delimiter & text formatting
        const escapeCsv = (val) => {
            if (val === null || val === undefined) return '""';
            let str = String(val).replace(/"/g, '""');
            return `"${str}"`;
        };

        const csvRows = dataRows.map(row => row.map(escapeCsv).join(','));
        const csvContent = '\uFEFF' + [headers.map(escapeCsv).join(','), ...csvRows].join('\r\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.setAttribute('href', url);
        const csvBrandSlug = String(appBrandName || 'CRM').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'CRM';
        link.setAttribute('download', `${csvBrandSlug}_Customer_Rankings_${dateStr}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }
}

// ============================================
// AI Training Studio Logic (Separate File Profiles)
// ============================================
let aiProfilesCache = [];
let currentActiveAiProfileId = null;

function toggleAiTrainingPanel() {
    const panel = document.getElementById('ai-training-panel');
    if (!panel) return;
    const isVisible = panel.style.display === 'flex';
    if (isVisible) {
        hideAiTrainingPanel();
    } else {
        showAiTrainingPanel();
    }
}

function showAiTrainingPanel() {
    switchMainPanel('ai-training');
    fetchAiProfiles();
}

function hideAiTrainingPanel() {
    if (currentLeadId) {
        switchMainPanel('detail');
    } else {
        switchMainPanel('empty');
    }
}

async function fetchAiProfiles() {
    try {
        const res = await fetch('/api/admin/ai-profiles');
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to load AI profiles');

        aiProfilesCache = data.profiles || [];
        currentActiveAiProfileId = data.activeProfileId || null;
        renderAiProfiles();

        // Load active profile (or first profile) into editor if editor is empty
        const idInput = document.getElementById('ai-prof-id');
        if (idInput && !idInput.value && aiProfilesCache.length > 0) {
            const target = aiProfilesCache.find(p => p.id === currentActiveAiProfileId) || aiProfilesCache[0];
            editAiProfile(target.id);
        }
    } catch (err) {
        console.error('Error fetching AI profiles:', err);
        const listEl = document.getElementById('ai-profiles-list');
        if (listEl) listEl.innerHTML = `<div style="color:#ef4444;font-size:0.85rem;">Error: ${err.message}</div>`;
    }
}

function renderAiProfiles() {
    const listEl = document.getElementById('ai-profiles-list');
    const bannerEl = document.getElementById('ai-active-status-banner');
    if (!listEl) return;

    const activeProf = aiProfilesCache.find(p => p.id === currentActiveAiProfileId);
    if (bannerEl) {
        if (activeProf) {
            bannerEl.innerHTML = `<span style="color:#10b981;font-weight:700;">🟢 Active AI: ${activeProf.name}</span> <span style="opacity:0.75;">(${activeProf.fileName})</span>`;
        } else {
            bannerEl.innerHTML = `<span style="color:#f59e0b;font-weight:700;">⏸️ All AI Training Profiles Paused</span> (AI auto-reply is paused)`;
        }
    }

    if (aiProfilesCache.length === 0) {
        listEl.innerHTML = `<div style="color:var(--text-secondary);font-size:0.85rem;">No saved training files yet. Click "+ New Training File" to create one.</div>`;
        return;
    }

    listEl.innerHTML = '';
    aiProfilesCache.forEach(p => {
        const isActive = p.id === currentActiveAiProfileId;
        const card = document.createElement('div');
        card.style.cssText = `
            padding: 12px;
            border-radius: 8px;
            border: 1.5px solid ${isActive ? '#10b981' : 'var(--border-color)'};
            background: ${isActive ? 'rgba(16, 185, 129, 0.08)' : 'var(--bg-primary)'};
        `;
        const safeId = String(p.id).replace(/'/g, "\\'");
        card.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                <div>
                    <div style="font-weight:700;font-size:0.95rem;color:var(--text-primary);">${p.name}</div>
                    <div style="font-size:0.75rem;color:var(--text-secondary);margin-top:2px;">📄 File: <code>${p.fileName}</code>${Array.isArray(p.sampleImages) && p.sampleImages.length > 0 ? ` &nbsp;•&nbsp; 📷 ${p.sampleImages.length} photo${p.sampleImages.length === 1 ? '' : 's'}` : ''}</div>
                    ${p.description ? `<div style="font-size:0.78rem;color:var(--text-secondary);margin-top:4px;">${p.description}</div>` : ''}
                </div>
                <span style="font-size:0.72rem;font-weight:700;padding:3px 8px;border-radius:12px;white-space:nowrap;background:${isActive ? '#dcfce7' : '#fef3c7'};color:${isActive ? '#15803d' : '#b45309'};">
                    ${isActive ? '● ACTIVE' : '⏸ PAUSED'}
                </span>
            </div>
            <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
                ${isActive
                    ? `<button onclick="pauseAllAiProfiles()" style="background:#f59e0b;color:white;border:none;padding:5px 11px;border-radius:5px;cursor:pointer;font-size:0.78rem;font-weight:700;">⏸ Pause</button>`
                    : `<button onclick="activateAiProfile('${safeId}')" style="background:#10b981;color:white;border:none;padding:5px 11px;border-radius:5px;cursor:pointer;font-size:0.78rem;font-weight:700;">▶ Resume / Activate</button>`
                }
                <button onclick="editAiProfile('${safeId}')" style="background:#3b82f6;color:white;border:none;padding:5px 11px;border-radius:5px;cursor:pointer;font-size:0.78rem;font-weight:600;">✏️ Edit</button>
                <button onclick="deleteAiProfile('${safeId}')" style="background:transparent;color:#ef4444;border:1px solid #fca5a5;padding:5px 10px;border-radius:5px;cursor:pointer;font-size:0.78rem;font-weight:600;">🗑️ Delete</button>
            </div>
        `;
        listEl.appendChild(card);
    });
}

function getEditorSampleImages() {
    const el = document.getElementById('ai-prof-sample-images');
    if (!el || !el.value) return [];
    try {
        const parsed = JSON.parse(el.value);
        return Array.isArray(parsed) ? parsed.filter(Boolean) : [];
    } catch (e) {
        return [];
    }
}

function setEditorSampleImages(urls) {
    const clean = Array.isArray(urls) ? urls.filter(Boolean) : [];
    const el = document.getElementById('ai-prof-sample-images');
    if (el) el.value = JSON.stringify(clean);
    renderAiProfileSampleGallery();
}

function renderAiProfileSampleGallery() {
    const gallery = document.getElementById('ai-prof-sample-gallery');
    const countEl = document.getElementById('ai-prof-photos-count');
    const urls = getEditorSampleImages();

    if (countEl) {
        countEl.innerText = `${urls.length} ${urls.length === 1 ? 'photo' : 'photos'} added`;
    }
    if (!gallery) return;

    if (urls.length === 0) {
        gallery.innerHTML = '';
        return;
    }

    gallery.innerHTML = urls.map((url, idx) => `
        <div style="position: relative; width: 76px; height: 76px; border-radius: 8px; overflow: hidden; border: 1px solid var(--border-color); background: var(--bg-surface); flex-shrink: 0;">
            <img src="${escapeHtmlSafe(url)}" alt="Sample ${idx + 1}" style="width: 100%; height: 100%; object-fit: cover; display: block;">
            <button type="button" onclick="removeAiProfileSamplePhoto(${idx})" title="Remove photo" style="position: absolute; top: 3px; right: 3px; width: 20px; height: 20px; border-radius: 50%; border: none; background: rgba(239, 68, 68, 0.92); color: #ffffff; font-size: 0.7rem; font-weight: 700; cursor: pointer; display: flex; align-items: center; justify-content: center; line-height: 1;">✕</button>
        </div>
    `).join('');
}

async function uploadAiProfileSamplePhotos(event) {
    const input = event.target;
    const files = Array.from(input?.files || []);
    if (files.length === 0) return;

    const btn = document.getElementById('ai-prof-add-photos-btn');
    const statusEl = document.getElementById('ai-prof-photos-status');
    if (btn) {
        btn.disabled = true;
        btn.innerText = 'Uploading...';
    }
    if (statusEl) {
        statusEl.style.color = '#2563eb';
        statusEl.innerText = `Uploading ${files.length} photo${files.length === 1 ? '' : 's'}...`;
    }

    try {
        const formData = new FormData();
        files.forEach((f) => formData.append('photos', f));
        const res = await fetch('/api/admin/ai-profiles/upload-photos', {
            method: 'POST',
            body: formData
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'Upload failed');

        const existing = getEditorSampleImages();
        const combined = [...existing, ...(data.urls || [])];
        setEditorSampleImages(combined);
        const checkbox = document.getElementById('ai-prof-photos');
        if (checkbox && combined.length > 0) checkbox.checked = true;

        if (statusEl) {
            statusEl.style.color = '#00a884';
            statusEl.innerText = `✓ Added ${data.urls.length} photo${data.urls.length === 1 ? '' : 's'} (click Save File to apply)`;
        }
    } catch (err) {
        console.error('Sample photo upload error:', err);
        if (statusEl) {
            statusEl.style.color = '#ef4444';
            statusEl.innerText = 'Upload failed: ' + err.message;
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerText = '📷 Add Photos';
        }
        if (input) input.value = '';
    }
}

function removeAiProfileSamplePhoto(index) {
    const urls = getEditorSampleImages();
    urls.splice(index, 1);
    setEditorSampleImages(urls);
    const statusEl = document.getElementById('ai-prof-photos-status');
    if (statusEl) {
        statusEl.style.color = 'var(--text-secondary)';
        statusEl.innerText = 'Photo removed (click Save File to apply)';
    }
}

function toggleAiProfilePaymentFields() {
    const chk = document.getElementById('ai-prof-payment-enabled');
    const body = document.getElementById('ai-prof-payment-body');
    if (body && chk) {
        body.style.display = chk.checked ? 'block' : 'none';
    }
}

function renderAiProfileQrPreview(url) {
    const box = document.getElementById('ai-prof-qr-preview');
    if (!box) return;
    const cleanUrl = String(url || '').trim();
    if (!cleanUrl) {
        box.innerHTML = '';
        return;
    }
    box.innerHTML = `<div style="display: inline-flex; align-items: center; gap: 10px; padding: 6px 10px; background: var(--bg-surface); border: 1px solid var(--border-color); border-radius: 8px;">
        <img src="${escapeHtmlSafe(cleanUrl)}" alt="UPI QR" style="width: 68px; height: 68px; object-fit: contain; border-radius: 6px; background: #fff; border: 1px solid #e5e7eb;" onerror="this.style.display='none'">
        <div style="font-size: 0.72rem; color: var(--text-secondary);">QR Code ready — sends ONLY when customer agrees to pay.</div>
    </div>`;
}

function clearAiProfileQrPhoto() {
    const qrInput = document.getElementById('ai-prof-qr');
    const statusEl = document.getElementById('ai-prof-qr-status');
    if (qrInput) qrInput.value = '';
    renderAiProfileQrPreview('');
    if (statusEl) {
        statusEl.style.color = 'var(--text-secondary)';
        statusEl.innerText = 'QR removed (click Save File to apply)';
    }
}

async function uploadAiProfileQrPhoto(event) {
    const input = event.target;
    const file = input?.files?.[0];
    if (!file) return;
    const btn = document.getElementById('ai-prof-qr-upload-btn');
    const statusEl = document.getElementById('ai-prof-qr-status');
    if (btn) { btn.disabled = true; btn.innerText = 'Uploading...'; }
    if (statusEl) { statusEl.style.color = '#2563eb'; statusEl.innerText = 'Uploading QR code photo...'; }

    try {
        const formData = new FormData();
        formData.append('photos', file);
        const res = await fetch('/api/admin/ai-profiles/upload-photos', {
            method: 'POST',
            body: formData
        });
        const data = await res.json();
        if (!res.ok || !data.success || !data.urls?.length) {
            throw new Error(data.error || 'QR upload failed');
        }
        const qrUrl = data.urls[0];
        const qrInput = document.getElementById('ai-prof-qr');
        if (qrInput) qrInput.value = qrUrl;
        const payChk = document.getElementById('ai-prof-payment-enabled');
        if (payChk) payChk.checked = true;
        toggleAiProfilePaymentFields();
        renderAiProfileQrPreview(qrUrl);
        if (statusEl) {
            statusEl.style.color = '#00a884';
            statusEl.innerText = '✓ QR uploaded (click Save File to apply)';
        }
    } catch (err) {
        if (statusEl) {
            statusEl.style.color = '#ef4444';
            statusEl.innerText = 'Upload failed: ' + err.message;
        }
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = '📷 Upload QR Photo'; }
        if (input) input.value = '';
    }
}

window.toggleAiProfilePaymentFields = toggleAiProfilePaymentFields;
window.renderAiProfileQrPreview = renderAiProfileQrPreview;
window.clearAiProfileQrPhoto = clearAiProfileQrPhoto;
window.uploadAiProfileQrPhoto = uploadAiProfileQrPhoto;

function editAiProfile(profileId) {
    const p = aiProfilesCache.find(item => item.id === profileId);
    if (!p) return;
    document.getElementById('ai-editor-title').innerText = `Editing: ${p.name} (${p.fileName})`;
    document.getElementById('ai-prof-id').value = p.id;
    document.getElementById('ai-prof-name').value = p.name || '';
    document.getElementById('ai-prof-business').value = p.businessName || '';
    document.getElementById('ai-prof-desc').value = p.description || '';
    document.getElementById('ai-prof-photos').checked = Boolean(p.sendSamplePhotos);
    setEditorSampleImages(p.sampleImages || []);

    const hasPay = Boolean(p.paymentEnabled || p.paymentQrImage || p.paymentUpiId);
    const payChk = document.getElementById('ai-prof-payment-enabled');
    if (payChk) payChk.checked = hasPay;
    const upiEl = document.getElementById('ai-prof-upi-id');
    if (upiEl) upiEl.value = p.paymentUpiId || '';
    const payeeEl = document.getElementById('ai-prof-payee-name');
    if (payeeEl) payeeEl.value = p.paymentPayeeName || '';
    const amtEl = document.getElementById('ai-prof-payment-amount');
    if (amtEl) amtEl.value = p.paymentAmount || '';
    const qrInput = document.getElementById('ai-prof-qr');
    if (qrInput) qrInput.value = p.paymentQrImage || '';
    const qrStatusEl = document.getElementById('ai-prof-qr-status');
    if (qrStatusEl) qrStatusEl.innerText = '';
    toggleAiProfilePaymentFields();
    renderAiProfileQrPreview(p.paymentQrImage || '');

    const statusEl = document.getElementById('ai-prof-photos-status');
    if (statusEl) statusEl.innerText = '';
    document.getElementById('ai-prof-instructions').value = p.instructions || '';
}

function startNewAiProfile() {
    document.getElementById('ai-editor-title').innerText = 'Create New AI Training File';
    document.getElementById('ai-prof-id').value = '';
    document.getElementById('ai-prof-name').value = '';
    document.getElementById('ai-prof-business').value = '';
    document.getElementById('ai-prof-desc').value = '';
    document.getElementById('ai-prof-photos').checked = false;
    setEditorSampleImages([]);

    const payChk = document.getElementById('ai-prof-payment-enabled');
    if (payChk) payChk.checked = false;
    const upiEl = document.getElementById('ai-prof-upi-id');
    if (upiEl) upiEl.value = '';
    const payeeEl = document.getElementById('ai-prof-payee-name');
    if (payeeEl) payeeEl.value = '';
    const amtEl = document.getElementById('ai-prof-payment-amount');
    if (amtEl) amtEl.value = '';
    const qrInput = document.getElementById('ai-prof-qr');
    if (qrInput) qrInput.value = '';
    const qrStatusEl = document.getElementById('ai-prof-qr-status');
    if (qrStatusEl) qrStatusEl.innerText = '';
    toggleAiProfilePaymentFields();
    renderAiProfileQrPreview('');

    const statusEl = document.getElementById('ai-prof-photos-status');
    if (statusEl) statusEl.innerText = '';
    document.getElementById('ai-prof-instructions').value = `You are a real, skilled human sales consultant chatting on WhatsApp.
Keep messages short (1 to 3 sentences), friendly, and natural.
Match the customer's language (English or Malayalam/Manglish).
NO EMOJIS.

YOUR SERVICE / PRODUCT:
- Explain what we offer clearly.
- Ask what the customer needs before sharing pricing.

PRICING & CLOSING:
- Share pricing only when they ask.
- When they are ready to start, give a score of 75-100 (High Score).`;
}

async function generateAiTraining() {
    const detailsEl = document.getElementById('ai-gen-details');
    const photosEl = document.getElementById('ai-gen-photos');
    const btn = document.getElementById('ai-gen-btn');

    const companyDetails = (detailsEl?.value || '').trim();
    const files = photosEl?.files || [];

    if (!companyDetails && files.length === 0) {
        alert('Please enter your company details or upload at least one photo/brochure.');
        return;
    }

    if (btn) {
        btn.disabled = true;
        btn.innerText = '✨ Generating Training...';
    }

    try {
        const formData = new FormData();
        formData.append('companyDetails', companyDetails);
        for (let i = 0; i < files.length; i++) {
            formData.append('photos', files[i]);
        }

        const res = await fetch('/api/admin/ai-profiles/generate', {
            method: 'POST',
            body: formData
        });
        const data = await res.json();
        if (!data.success || !data.generated) {
            throw new Error(data.error || 'Failed to generate AI training');
        }

        const g = data.generated;
        const uploadedUrls = data.uploadedImageUrls || [];

        document.getElementById('ai-editor-title').innerText = `Generated: ${g.name} (Unsaved — Click Save)`;
        document.getElementById('ai-prof-id').value = '';
        document.getElementById('ai-prof-name').value = g.name || '';
        document.getElementById('ai-prof-business').value = g.businessName || '';
        document.getElementById('ai-prof-desc').value = g.description || '';
        document.getElementById('ai-prof-instructions').value = g.instructions || '';
        setEditorSampleImages(uploadedUrls);
        document.getElementById('ai-prof-photos').checked = uploadedUrls.length > 0;

        alert('AI training generated! Review it on the right and click "Save & Activate" to save it to its own file.');
    } catch (err) {
        alert('Generation failed: ' + err.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerText = '✨ Generate AI Training';
        }
    }
}

async function saveAiProfile(activate) {
    const id = document.getElementById('ai-prof-id').value.trim();
    const name = document.getElementById('ai-prof-name').value.trim();
    const businessName = document.getElementById('ai-prof-business').value.trim();
    const description = document.getElementById('ai-prof-desc').value.trim();
    const sendSamplePhotos = document.getElementById('ai-prof-photos').checked;
    const paymentEnabled = Boolean(document.getElementById('ai-prof-payment-enabled')?.checked);
    const paymentUpiId = (document.getElementById('ai-prof-upi-id')?.value || '').trim();
    const paymentPayeeName = (document.getElementById('ai-prof-payee-name')?.value || '').trim();
    const paymentAmount = (document.getElementById('ai-prof-payment-amount')?.value || '').trim();
    const paymentQrImage = (document.getElementById('ai-prof-qr')?.value || '').trim();
    const instructions = document.getElementById('ai-prof-instructions').value.trim();
    let sampleImages = undefined;
    try {
        const rawImgs = document.getElementById('ai-prof-sample-images').value;
        if (rawImgs) sampleImages = JSON.parse(rawImgs);
    } catch (e) {}

    if (!name || !instructions) {
        alert('Please enter both Profile Name and AI Training Instructions.');
        return;
    }

    try {
        const res = await fetch('/api/admin/ai-profiles', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                id, name, businessName, description,
                sendSamplePhotos, sampleImages,
                paymentEnabled, paymentUpiId, paymentPayeeName, paymentAmount, paymentQrImage,
                instructions, activate
            })
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to save profile');

        aiProfilesCache = data.profiles || [];
        currentActiveAiProfileId = data.activeProfileId || null;
        if (data.profile) {
            document.getElementById('ai-prof-id').value = data.profile.id;
            document.getElementById('ai-editor-title').innerText = `Editing: ${data.profile.name} (${data.profile.fileName})`;
        }
        renderAiProfiles();
        alert(activate ? `Saved to ${data.profile.fileName} and activated!` : `Saved to ${data.profile.fileName}!`);
    } catch (err) {
        alert('Save failed: ' + err.message);
    }
}

async function activateAiProfile(profileId) {
    try {
        const res = await fetch('/api/admin/ai-profiles/activate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profileId })
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to activate profile');
        aiProfilesCache = data.profiles || [];
        currentActiveAiProfileId = data.activeProfileId || null;
        renderAiProfiles();
    } catch (err) {
        alert('Activation failed: ' + err.message);
    }
}

async function pauseAllAiProfiles() {
    try {
        const res = await fetch('/api/admin/ai-profiles/activate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ profileId: null })
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to pause AI');
        aiProfilesCache = data.profiles || [];
        currentActiveAiProfileId = null;
        renderAiProfiles();
    } catch (err) {
        alert('Pause failed: ' + err.message);
    }
}

async function deleteAiProfile(profileId) {
    if (!confirm('Delete this saved AI training file? This cannot be undone.')) return;
    try {
        const safeId = encodeURIComponent(profileId);
        const res = await fetch(`/api/admin/ai-profiles/${safeId}`, { method: 'DELETE' });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Delete failed');
        aiProfilesCache = data.profiles || [];
        currentActiveAiProfileId = data.activeProfileId || null;
        if (document.getElementById('ai-prof-id').value === profileId) {
            startNewAiProfile();
        }
        renderAiProfiles();
    } catch (err) {
        alert('Delete failed: ' + err.message);
    }
}

window.toggleAiTrainingPanel = toggleAiTrainingPanel;
window.showAiTrainingPanel = showAiTrainingPanel;
window.hideAiTrainingPanel = hideAiTrainingPanel;
window.editAiProfile = editAiProfile;
window.startNewAiProfile = startNewAiProfile;
window.generateAiTraining = generateAiTraining;
window.saveAiProfile = saveAiProfile;
window.activateAiProfile = activateAiProfile;
window.pauseAllAiProfiles = pauseAllAiProfiles;
window.deleteAiProfile = deleteAiProfile;
let selectedInterestsList = [];
let interestSearchTimer = null;
let lastTargetingSuggestions = [];

function formatTargetingTypeLabel(rawType) {
    const t = String(rawType || 'interests').trim().toLowerCase();
    const labels = {
        work_positions: 'JOB TITLE',
        work_employers: 'EMPLOYER',
        industries: 'INDUSTRY',
        education_statuses: 'EDUCATION',
        education_majors: 'EDUCATION',
        education_schools: 'EDUCATION',
        behaviors: 'BEHAVIOUR',
        life_events: 'LIFE EVENT',
        family_statuses: 'DEMOGRAPHICS',
        relationship_statuses: 'DEMOGRAPHICS',
        income: 'DEMOGRAPHICS',
        net_worth: 'DEMOGRAPHICS',
        home_ownership: 'DEMOGRAPHICS',
        demographics: 'DEMOGRAPHICS',
        interests: 'INTEREST',
        adinterest: 'INTEREST'
    };
    return labels[t] || t.replace(/_/g, ' ').toUpperCase();
}

function renderSelectedInterests() {
    const chipsEl = document.getElementById('selected-interests-chips');
    const hiddenEl = document.getElementById('camp-interests');
    if (hiddenEl) {
        hiddenEl.value = selectedInterestsList.map(i => i.name).join(', ');
    }
    if (!chipsEl) return;
    chipsEl.innerHTML = '';
    selectedInterestsList.forEach(item => {
        const badgeLabel = formatTargetingTypeLabel(item.type);
        const pathText = Array.isArray(item.path) ? item.path.join(' > ') : (item.path || '');
        const chip = document.createElement('span');
        chip.title = pathText || badgeLabel;
        chip.style.cssText = 'display:inline-flex;align-items:center;gap:6px;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;padding:4px 10px;border-radius:16px;font-size:0.78rem;font-weight:600;';
        chip.innerHTML = `<span style="font-size:0.65rem;background:#dbeafe;color:#1e40af;padding:1px 6px;border-radius:999px;font-weight:700;">${escapeHtmlSafe(badgeLabel)}</span><span>${escapeHtmlSafe(item.name)}</span><button type="button" onclick="removeSelectedInterest('${String(item.id).replace(/'/g, "\\'")}')" style="background:none;border:none;color:#1d4ed8;cursor:pointer;font-weight:700;font-size:0.9rem;padding:0;line-height:1;">×</button>`;
        chipsEl.appendChild(chip);
    });
}

function addSelectedInterest(idOrObj, name, type, path) {
    const item = (typeof idOrObj === 'object' && idOrObj !== null)
        ? idOrObj
        : { id: idOrObj, name, type: type || 'interests', path: path || [] };
    if (!item || !item.id) return;
    const normType = String(item.type || 'interests').trim().toLowerCase() === 'adinterest'
        ? 'interests'
        : String(item.type || 'interests').trim().toLowerCase();

    if (!selectedInterestsList.some(i => String(i.id) === String(item.id) && String(i.type || 'interests') === normType)) {
        selectedInterestsList.push({
            id: item.id,
            name: item.name,
            type: normType,
            path: item.path || [],
            audience_size_upper_bound: item.audience_size_upper_bound || null
        });
        renderSelectedInterests();
    }
    const input = document.getElementById('camp-interest-search');
    const dropdown = document.getElementById('interest-suggestions-dropdown');
    if (input) input.value = '';
    if (dropdown) dropdown.style.display = 'none';
}

function selectDetailedTargetingByIndex(idx) {
    const item = lastTargetingSuggestions[idx];
    if (item) addSelectedInterest(item);
}

function renderDetailedTargetingDropdown(items, emptyMessage = 'No matching targeting options found') {
    const dropdown = document.getElementById('interest-suggestions-dropdown');
    if (!dropdown) return;
    lastTargetingSuggestions = Array.isArray(items) ? items.slice(0, 40) : [];

    if (lastTargetingSuggestions.length === 0) {
        dropdown.innerHTML = `<div style="padding:10px 12px;font-size:0.8rem;color:var(--text-secondary);">${escapeHtmlSafe(emptyMessage)}</div>`;
        dropdown.style.display = 'block';
        return;
    }

    dropdown.innerHTML = lastTargetingSuggestions.map((item, idx) => {
        const badgeLabel = formatTargetingTypeLabel(item.type);
        const pathText = Array.isArray(item.path) ? item.path.join(' > ') : (item.path || '');
        const sizeText = item.audience_size_upper_bound ? `Size: ~${Number(item.audience_size_upper_bound).toLocaleString()}` : '';
        return `<div onclick="selectDetailedTargetingByIndex(${idx})" style="padding:8px 12px;cursor:pointer;border-bottom:1px solid var(--border-color);display:flex;justify-content:space-between;align-items:center;gap:10px;font-size:0.84rem;" onmouseover="this.style.background='var(--bg-primary)'" onmouseout="this.style.background='transparent'">
            <div style="min-width:0;">
                <div style="font-weight:600;color:var(--text-primary);display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span>${escapeHtmlSafe(item.name)}</span>
                    <span style="font-size:0.65rem;background:#e0e7ff;color:#3730a3;padding:2px 6px;border-radius:4px;font-weight:700;">${escapeHtmlSafe(badgeLabel)}</span>
                </div>
                ${pathText ? `<div style="font-size:0.72rem;color:var(--text-secondary);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtmlSafe(pathText)}</div>` : ''}
            </div>
            ${sizeText ? `<span style="font-size:0.72rem;color:var(--text-secondary);white-space:nowrap;">${escapeHtmlSafe(sizeText)}</span>` : ''}
        </div>`;
    }).join('');
    dropdown.style.display = 'block';
}

async function browseMetaTargeting() {
    const dropdown = document.getElementById('interest-suggestions-dropdown');
    const btn = document.getElementById('camp-targeting-browse-btn');
    if (btn) { btn.disabled = true; btn.innerText = 'Loading...'; }
    try {
        const adAccountId = connectedAdAccounts[0]?.id || '';
        const params = new URLSearchParams();
        if (adAccountId) params.set('adAccountId', adAccountId);
        const res = await fetch(`/api/ads/targeting/browse?${params.toString()}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to browse targeting');
        renderDetailedTargetingDropdown(data.data || [], 'No targeting categories returned for this ad account');
    } catch (err) {
        if (dropdown) {
            dropdown.innerHTML = `<div style="padding:10px 12px;font-size:0.8rem;color:#ef4444;">${escapeHtmlSafe(err.message)}</div>`;
            dropdown.style.display = 'block';
        }
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = 'Browse'; }
    }
}

function removeSelectedInterest(id) {
    selectedInterestsList = selectedInterestsList.filter(i => String(i.id) !== String(id));
    renderSelectedInterests();
}

(function initInterestAutocomplete() {
    const setup = () => {
        const input = document.getElementById('camp-interest-search');
        const dropdown = document.getElementById('interest-suggestions-dropdown');
        if (!input || !dropdown) return;

        input.addEventListener('input', () => {
            const q = input.value.trim();
            clearTimeout(interestSearchTimer);
            if (q.length < 2) {
                dropdown.style.display = 'none';
                return;
            }
            interestSearchTimer = setTimeout(async () => {
                try {
                    const adAccountId = connectedAdAccounts[0]?.id || '';
                    const params = new URLSearchParams({ type: 'detailed', q });
                    if (adAccountId) params.set('adAccountId', adAccountId);
                    const res = await fetch(`/api/ads/targeting/search?${params.toString()}`);
                    const data = await res.json();
                    const items = data.data || [];
                    renderDetailedTargetingDropdown(items, `No demographics, interests or behaviours found for "${q}"`);
                } catch (err) {
                    dropdown.style.display = 'none';
                }
            }, 300);
        });

        document.addEventListener('click', (e) => {
            if (!e.target.closest('#camp-interest-search') && !e.target.closest('#interest-suggestions-dropdown') && !e.target.closest('#camp-targeting-browse-btn')) {
                dropdown.style.display = 'none';
            }
        });
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', setup);
    } else {
        setup();
    }
})();

window.focusLocationOnMap = focusLocationOnMap;
window.removeLocationChip = removeLocationChip;
window.addSelectedInterest = addSelectedInterest;
window.selectDetailedTargetingByIndex = selectDetailedTargetingByIndex;
window.browseMetaTargeting = browseMetaTargeting;
window.removeSelectedInterest = removeSelectedInterest;
window.toggleLocationScope = toggleLocationScope;
window.useCurrentLocationForAd = useCurrentLocationForAd;
async function setLeadCallStatus(status) {
    const dropdown = document.getElementById('chat-menu-dropdown');
    if (dropdown) dropdown.style.display = 'none';
    if (!currentLeadId) return;

    const currentLead = allLeadsCache.find(l => l.id === currentLeadId);
    try {
        const response = await fetch(`/api/admin/leads/${currentLeadId}/called`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ call_status: status })
        });
        const resData = await response.json();
        if (resData.success) {
            if (currentLead) {
                currentLead.called = resData.called;
                currentLead.call_status = resData.call_status;
                currentLead.called_at = resData.called ? new Date().toISOString() : null;
            }
            renderLeads();
            renderCrmPanel();
            const cs = resData.call_status;
            const calledHeaderBadge = cs === 'CALLED'
                ? `<span style="background: #10b981; color: white; font-size: 0.75rem; font-weight: 700; border-radius: 4px; padding: 2px 7px; display: inline-flex; align-items: center; gap: 3px;">📞 CALLED</span>`
                : (cs === 'NOT_TAKEN'
                    ? `<span style="background: #f59e0b; color: white; font-size: 0.75rem; font-weight: 700; border-radius: 4px; padding: 2px 7px; display: inline-flex; align-items: center; gap: 3px;">📵 NOT TAKEN</span>`
                    : `<span style="background: #ef4444; color: white; font-size: 0.75rem; font-weight: 700; border-radius: 4px; padding: 2px 7px; display: inline-flex; align-items: center; gap: 3px;">NOT CALLED</span>`);
            const detailBadges = document.getElementById('detail-badges');
            if (detailBadges && currentLead) {
                detailBadges.innerHTML = `${calledHeaderBadge} ${formatLeadScoreBadge(currentLead)}`;
            }
            updateMenuCalledState(resData.called);
        }
    } catch (err) {
        console.error('Error setting call status:', err);
    }
}

function onLeadSearchInput(val) {
    currentSearchQuery = (val || '').trim();
    const clearBtn = document.getElementById('lead-search-clear');
    if (clearBtn) clearBtn.style.display = currentSearchQuery ? 'flex' : 'none';
    renderLeads();
}

function clearLeadSearch() {
    currentSearchQuery = '';
    const input = document.getElementById('lead-search-input');
    const clearBtn = document.getElementById('lead-search-clear');
    if (input) input.value = '';
    if (clearBtn) clearBtn.style.display = 'none';
    renderLeads();
}

// iPhone-style: hide search bar when scrolling down, show when at top
(function initLeadSearchScroll() {
    const setup = () => {
        const listEl = document.getElementById('leads-list');
        const wrapper = document.getElementById('lead-search-wrapper');
        if (!listEl || !wrapper) return;
        listEl.addEventListener('scroll', () => {
            if (currentSearchQuery) return; // keep visible while searching
            if (listEl.scrollTop > 15) {
                wrapper.style.maxHeight = '0px';
                wrapper.style.opacity = '0';
                wrapper.style.paddingTop = '0px';
                wrapper.style.paddingBottom = '0px';
                wrapper.style.borderBottomWidth = '0px';
            } else {
                wrapper.style.maxHeight = '60px';
                wrapper.style.opacity = '1';
                wrapper.style.paddingTop = '8px';
                wrapper.style.paddingBottom = '8px';
                wrapper.style.borderBottomWidth = '1px';
            }
        }, { passive: true });
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', setup);
    } else {
        setup();
    }
})();

// ============================================
// Settings Modal: Chat Wallpaper, Meta Profile, System Alerts
// ============================================
let draftWallpaper = { color: 'default', image: '', showDoodle: true };

function hexToRgba(hex, alpha) {
    const clean = String(hex || '').replace('#', '').trim();
    if (clean.length === 3) {
        const r = parseInt(clean[0] + clean[0], 16);
        const g = parseInt(clean[1] + clean[1], 16);
        const b = parseInt(clean[2] + clean[2], 16);
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    if (clean.length === 6) {
        const r = parseInt(clean.slice(0, 2), 16);
        const g = parseInt(clean.slice(2, 4), 16);
        const b = parseInt(clean.slice(4, 6), 16);
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    return `rgba(239, 234, 226, ${alpha})`;
}

function getWallpaperStyles(wp) {
    const isDark = document.body.classList.contains('dark-mode');
    if (wp.image) {
        return {
            bgColor: isDark ? '#0b141a' : '#efeae2',
            bgImage: `url('${wp.image}')`,
            bgSize: 'cover',
            bgRepeat: 'no-repeat',
            bgPos: 'center'
        };
    }
    const resolvedHex = (wp.color && wp.color !== 'default')
        ? wp.color
        : (isDark ? '#0b141a' : '#efeae2');

    if (wp.showDoodle) {
        // Soft authentic WhatsApp doodle blended gently through the chosen color
        const overlayTint = hexToRgba(resolvedHex, isDark || resolvedHex.startsWith('#0') || resolvedHex.startsWith('#1') ? 0.90 : 0.85);
        return {
            bgColor: resolvedHex,
            bgImage: `linear-gradient(${overlayTint}, ${overlayTint}), url('/images/bg-chat-room.png')`,
            bgSize: '360px auto',
            bgRepeat: 'repeat',
            bgPos: 'top left'
        };
    }

    return {
        bgColor: resolvedHex,
        bgImage: 'none',
        bgSize: 'auto',
        bgRepeat: 'no-repeat',
        bgPos: 'center'
    };
}

function applyWallpaperStylesToElement(el, wp) {
    if (!el) return;
    const s = getWallpaperStyles(wp);
    el.style.setProperty('background-color', s.bgColor, 'important');
    el.style.setProperty('background-image', s.bgImage, 'important');
    el.style.setProperty('background-size', s.bgSize, 'important');
    el.style.setProperty('background-repeat', s.bgRepeat, 'important');
    el.style.setProperty('background-position', s.bgPos, 'important');
}

function loadSavedWallpaper() {
    try {
        const raw = localStorage.getItem('wa_chat_wallpaper');
        if (raw) {
            const parsed = JSON.parse(raw);
            draftWallpaper = {
                color: parsed.color || 'default',
                image: parsed.image || '',
                showDoodle: parsed.showDoodle !== false
            };
        }
    } catch (e) {}
    applyWallpaperToChat(draftWallpaper);
}

function applyWallpaperToChat(wp) {
    const chatWin = document.getElementById('chat-window');
    if (!chatWin) return;
    applyWallpaperStylesToElement(chatWin, wp || draftWallpaper);
}

function updateSelectedColorRing() {
    const grid = document.getElementById('wp-color-grid');
    if (!grid) return;
    grid.querySelectorAll('button[data-wp-color]').forEach(btn => {
        const isSelected = !draftWallpaper.image && btn.getAttribute('data-wp-color') === draftWallpaper.color;
        btn.style.borderColor = isSelected ? '#00a884' : 'var(--border-color)';
        btn.style.boxShadow = isSelected ? '0 0 0 2px rgba(0, 168, 132, 0.35)' : 'none';
    });
    const customPicker = document.getElementById('wp-custom-color');
    if (customPicker && draftWallpaper.color && draftWallpaper.color.startsWith('#')) {
        customPicker.value = draftWallpaper.color;
    }
}

function previewWallpaperChanges() {
    const toggle = document.getElementById('wp-doodle-toggle');
    if (toggle) draftWallpaper.showDoodle = toggle.checked;
    const box = document.getElementById('wp-preview-box');
    applyWallpaperStylesToElement(box, draftWallpaper);
    // Live-preview directly on the chat window behind the modal too!
    applyWallpaperToChat(draftWallpaper);
    updateSelectedColorRing();
}

function selectWallpaperColor(color) {
    draftWallpaper.color = color;
    draftWallpaper.image = '';
    const fileInput = document.getElementById('wp-file-input');
    if (fileInput) fileInput.value = '';
    previewWallpaperChanges();
}

function clearWallpaperImage() {
    draftWallpaper.image = '';
    const fileInput = document.getElementById('wp-file-input');
    if (fileInput) fileInput.value = '';
    previewWallpaperChanges();
}

function handleWallpaperUpload(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
            const canvas = document.createElement('canvas');
            const maxW = 1080;
            const scale = img.width > maxW ? maxW / img.width : 1;
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            draftWallpaper.image = canvas.toDataURL('image/jpeg', 0.78);
            previewWallpaperChanges();
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
}

function saveWallpaperSettings() {
    const toggle = document.getElementById('wp-doodle-toggle');
    if (toggle) draftWallpaper.showDoodle = toggle.checked;
    const statusEl = document.getElementById('wp-save-status');
    try {
        localStorage.setItem('wa_chat_wallpaper', JSON.stringify(draftWallpaper));
    } catch (e) {
        if (statusEl) {
            statusEl.style.color = '#ef4444';
            statusEl.innerText = 'Image is too large for browser storage. Try a smaller photo.';
        }
        return;
    }
    applyWallpaperToChat(draftWallpaper);
    if (statusEl) {
        statusEl.style.color = '#00a884';
        statusEl.innerText = '✅ Chat wallpaper applied!';
    }
    setTimeout(() => {
        closeSettingsModal();
        if (statusEl) statusEl.innerText = '';
    }, 350);
}

function resetWallpaperToDefault() {
    draftWallpaper = { color: 'default', image: '', showDoodle: true };
    try { localStorage.removeItem('wa_chat_wallpaper'); } catch (e) {}
    const toggle = document.getElementById('wp-doodle-toggle');
    if (toggle) toggle.checked = true;
    const fileInput = document.getElementById('wp-file-input');
    if (fileInput) fileInput.value = '';
    previewWallpaperChanges();
    applyWallpaperToChat(draftWallpaper);
    const statusEl = document.getElementById('wp-save-status');
    if (statusEl) {
        statusEl.style.color = '#00a884';
        statusEl.innerText = '✓ Reset to default WhatsApp wallpaper.';
    }
}

function openSettingsModal(initialTab = 'wallpaper') {
    const modal = document.getElementById('settings-modal');
    if (!modal) return;
    // Reload saved wallpaper so cancelling without clicking Apply restores saved state
    loadSavedWallpaper();
    modal.style.display = 'flex';
    const toggle = document.getElementById('wp-doodle-toggle');
    if (toggle) toggle.checked = draftWallpaper.showDoodle;
    const statusEl = document.getElementById('wp-save-status');
    if (statusEl) statusEl.innerText = '';
    previewWallpaperChanges();
    switchSettingsTab(initialTab);
}

function closeSettingsModal() {
    const modal = document.getElementById('settings-modal');
    if (modal) modal.style.display = 'none';
    // Restore persisted wallpaper if user previewed but closed without saving
    loadSavedWallpaper();
}

function switchSettingsTab(tab) {
    ['wallpaper', 'meta', 'alerts', 'security'].forEach(t => {
        const btn = document.getElementById(`set-tab-${t}`);
        const pane = document.getElementById(`set-pane-${t}`);
        if (btn) btn.classList.toggle('active', t === tab);
        if (pane) pane.style.display = t === tab ? 'block' : 'none';
    });
    if (tab === 'meta') loadMetaBusinessProfile();
    if (tab === 'alerts') loadAlertSettings();
    if (tab === 'security') loadSecuritySettings();
}

function applyMetaProfileToForm(p, phoneInfo) {
    if (p) {
        const dpEl = document.getElementById('meta-prof-dp');
        if (dpEl && p.profile_picture_url) dpEl.src = p.profile_picture_url;
        document.getElementById('meta-prof-about').value = p.about || '';
        document.getElementById('meta-prof-desc').value = p.description || '';
        document.getElementById('meta-prof-address').value = p.address || '';
        document.getElementById('meta-prof-email').value = p.email || '';
        document.getElementById('meta-prof-website').value = (Array.isArray(p.websites) && p.websites[0]) ? p.websites[0] : '';
        const web2 = document.getElementById('meta-prof-website2');
        if (web2) web2.value = (Array.isArray(p.websites) && p.websites[1]) ? p.websites[1] : '';
        if (p.vertical) {
            const sel = document.getElementById('meta-prof-vertical');
            if (sel && Array.from(sel.options).some(o => o.value === p.vertical)) {
                sel.value = p.vertical;
            }
        }
    }
    if (phoneInfo) {
        const nameEl = document.getElementById('meta-prof-name');
        const phoneEl = document.getElementById('meta-prof-phone');
        const badgesEl = document.getElementById('meta-prof-badges');
        if (nameEl) nameEl.innerText = phoneInfo.verified_name || 'WhatsApp Business';
        if (phoneEl) phoneEl.innerText = phoneInfo.display_phone_number || '';
        if (badgesEl) {
            const status = phoneInfo.status || '';
            const quality = phoneInfo.quality_rating || '';
            badgesEl.innerHTML = [
                status ? `<span style="font-size:0.68rem;font-weight:700;padding:2px 7px;border-radius:999px;background:rgba(0,168,132,0.15);color:#00a884;">● ${status}</span>` : '',
                quality ? `<span style="font-size:0.68rem;font-weight:700;padding:2px 7px;border-radius:999px;background:rgba(34,197,94,0.15);color:#16a34a;">Quality: ${quality}</span>` : ''
            ].filter(Boolean).join('');
        }
    }
}

async function loadMetaBusinessProfile() {
    const statusEl = document.getElementById('meta-profile-status');
    if (statusEl) statusEl.innerText = 'Loading live WhatsApp Business Profile from Meta...';
    try {
        const res = await fetch('/api/admin/meta-profile');
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to load Meta profile');
        applyMetaProfileToForm(data.profile || {}, data.phoneInfo || {});
        if (statusEl) statusEl.innerHTML = '<span style="color:#00a884;font-weight:600;">✓ Live profile loaded directly from Meta WhatsApp.</span>';
    } catch (err) {
        if (statusEl) statusEl.innerHTML = `<span style="color:#ef4444;">Error loading Meta profile: ${err.message}</span>`;
    }
}

const metaDpCropState = {
    img: null,
    stageSize: 260,
    baseScale: 1,
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
    bgColor: '#000000',
    dragging: false,
    lastX: 0,
    lastY: 0,
    listenersBound: false
};

function bindMetaDpStageListeners() {
    if (metaDpCropState.listenersBound) return;
    const stage = document.getElementById('dp-crop-stage');
    if (!stage) return;
    metaDpCropState.listenersBound = true;

    stage.addEventListener('pointerdown', (e) => {
        if (!metaDpCropState.img) return;
        metaDpCropState.dragging = true;
        metaDpCropState.lastX = e.clientX;
        metaDpCropState.lastY = e.clientY;
        stage.style.cursor = 'grabbing';
        if (stage.setPointerCapture) {
            try { stage.setPointerCapture(e.pointerId); } catch (_) {}
        }
    });

    stage.addEventListener('pointermove', (e) => {
        if (!metaDpCropState.dragging) return;
        const dx = e.clientX - metaDpCropState.lastX;
        const dy = e.clientY - metaDpCropState.lastY;
        metaDpCropState.lastX = e.clientX;
        metaDpCropState.lastY = e.clientY;
        metaDpCropState.offsetX += dx;
        metaDpCropState.offsetY += dy;
        renderMetaDpCanvas();
    });

    const stopDrag = (e) => {
        if (!metaDpCropState.dragging) return;
        metaDpCropState.dragging = false;
        stage.style.cursor = 'grab';
        if (e && stage.releasePointerCapture) {
            try { stage.releasePointerCapture(e.pointerId); } catch (_) {}
        }
    };
    stage.addEventListener('pointerup', stopDrag);
    stage.addEventListener('pointercancel', stopDrag);

    stage.addEventListener('wheel', (e) => {
        if (!metaDpCropState.img) return;
        e.preventDefault();
        const nextZoom = Math.max(0.3, Math.min(3, metaDpCropState.zoom + (e.deltaY < 0 ? 0.08 : -0.08)));
        metaDpCropState.zoom = Number(nextZoom.toFixed(2));
        const slider = document.getElementById('dp-crop-zoom');
        if (slider) slider.value = String(metaDpCropState.zoom);
        renderMetaDpCanvas();
    }, { passive: false });
}

function renderMetaDpCanvas() {
    const canvas = document.getElementById('dp-crop-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const size = metaDpCropState.stageSize;

    ctx.fillStyle = metaDpCropState.bgColor || '#000000';
    ctx.fillRect(0, 0, size, size);

    const img = metaDpCropState.img;
    if (!img) return;

    const scale = metaDpCropState.baseScale * metaDpCropState.zoom;
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    const x = (size - drawW) / 2 + metaDpCropState.offsetX;
    const y = (size - drawH) / 2 + metaDpCropState.offsetY;
    ctx.drawImage(img, x, y, drawW, drawH);
}

function setMetaDpBg(color) {
    metaDpCropState.bgColor = color || '#000000';
    const stage = document.getElementById('dp-crop-stage');
    if (stage) stage.style.background = metaDpCropState.bgColor;
    const customInput = document.getElementById('dp-crop-custom-bg');
    if (customInput && /^#[0-9a-f]{6}$/i.test(metaDpCropState.bgColor)) {
        customInput.value = metaDpCropState.bgColor;
    }
    document.querySelectorAll('.dp-bg-swatch').forEach((btn) => {
        const isMatch = (btn.dataset.color || '').toLowerCase() === metaDpCropState.bgColor.toLowerCase();
        btn.style.border = isMatch ? '2px solid #00a884' : '2px solid var(--border-color)';
    });
    renderMetaDpCanvas();
}

function updateMetaDpZoom(val) {
    metaDpCropState.zoom = Math.max(0.3, Math.min(3, Number(val) || 1));
    renderMetaDpCanvas();
}

function fitMetaDpToCircle() {
    metaDpCropState.zoom = 0.85;
    metaDpCropState.offsetX = 0;
    metaDpCropState.offsetY = 0;
    const slider = document.getElementById('dp-crop-zoom');
    if (slider) slider.value = String(metaDpCropState.zoom);
    renderMetaDpCanvas();
}

function fillMetaDpCircle() {
    const img = metaDpCropState.img;
    if (!img) return;
    const coverZoom = Math.max(img.width, img.height) / Math.max(1, Math.min(img.width, img.height));
    metaDpCropState.zoom = Math.min(3, Number(coverZoom.toFixed(2)));
    metaDpCropState.offsetX = 0;
    metaDpCropState.offsetY = 0;
    const slider = document.getElementById('dp-crop-zoom');
    if (slider) slider.value = String(metaDpCropState.zoom);
    renderMetaDpCanvas();
}

function openMetaDpCropper(event) {
    const file = event?.target?.files && event.target.files[0];
    if (!file) return;
    event.target.value = '';

    const reader = new FileReader();
    reader.onload = () => {
        const img = new Image();
        img.onload = () => {
            metaDpCropState.img = img;
            metaDpCropState.baseScale = Math.min(
                metaDpCropState.stageSize / Math.max(1, img.width),
                metaDpCropState.stageSize / Math.max(1, img.height)
            );
            metaDpCropState.zoom = 0.9;
            metaDpCropState.offsetX = 0;
            metaDpCropState.offsetY = 0;

            const slider = document.getElementById('dp-crop-zoom');
            if (slider) slider.value = String(metaDpCropState.zoom);

            bindMetaDpStageListeners();
            setMetaDpBg(metaDpCropState.bgColor || '#000000');

            const modal = document.getElementById('dp-crop-modal');
            if (modal) modal.style.display = 'flex';
            renderMetaDpCanvas();
        };
        img.onerror = () => alert('Could not load selected image. Please choose a valid JPG or PNG.');
        img.src = reader.result;
    };
    reader.readAsDataURL(file);
}

function closeMetaDpCropper() {
    const modal = document.getElementById('dp-crop-modal');
    if (modal) modal.style.display = 'none';
    metaDpCropState.img = null;
}

async function confirmAndUploadMetaDp() {
    const img = metaDpCropState.img;
    if (!img) return;
    const saveBtn = document.getElementById('dp-crop-save-btn');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.innerText = 'Saving...'; }

    try {
        const outSize = 640;
        const ratio = outSize / metaDpCropState.stageSize;
        const outCanvas = document.createElement('canvas');
        outCanvas.width = outSize;
        outCanvas.height = outSize;
        const ctx = outCanvas.getContext('2d');

        // Always paint solid background so transparent logos never turn white-on-white
        ctx.fillStyle = metaDpCropState.bgColor || '#000000';
        ctx.fillRect(0, 0, outSize, outSize);

        const scale = metaDpCropState.baseScale * metaDpCropState.zoom * ratio;
        const drawW = img.width * scale;
        const drawH = img.height * scale;
        const x = (outSize - drawW) / 2 + metaDpCropState.offsetX * ratio;
        const y = (outSize - drawH) / 2 + metaDpCropState.offsetY * ratio;
        ctx.drawImage(img, x, y, drawW, drawH);

        const localPreviewUrl = outCanvas.toDataURL('image/jpeg', 0.92);
        const blob = await new Promise((resolve) => outCanvas.toBlob(resolve, 'image/jpeg', 0.92));
        if (!blob) throw new Error('Failed to render cropped image.');

        await uploadMetaProfilePhotoFile(blob, 'whatsapp-dp.jpg', localPreviewUrl);
        closeMetaDpCropper();
    } catch (err) {
        alert('Photo upload failed: ' + err.message);
    } finally {
        if (saveBtn) { saveBtn.disabled = false; saveBtn.innerText = '✅ Save DP'; }
    }
}

async function uploadMetaProfilePhotoFile(fileOrBlob, filename = 'whatsapp-dp.jpg', localPreviewUrl = '') {
    const btn = document.getElementById('meta-prof-dp-btn');
    const statusEl = document.getElementById('meta-profile-status');
    if (btn) { btn.disabled = true; btn.innerText = 'Uploading...'; }
    if (statusEl) statusEl.innerHTML = '<span style="color:#0284c7;font-weight:600;">Uploading adjusted Business Profile Photo directly to Meta...</span>';

    try {
        const formData = new FormData();
        formData.append('photo', fileOrBlob, filename);
        const res = await fetch('/api/admin/meta-profile/photo', {
            method: 'POST',
            body: formData
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Meta photo upload failed');
        const dpEl = document.getElementById('meta-prof-dp');
        if (dpEl) {
            dpEl.src = localPreviewUrl || data.profile_picture_url;
        }
        if (statusEl) statusEl.innerHTML = '<span style="color:#00a884;font-weight:700;">✅ Profile photo updated directly on Meta WhatsApp!</span>';
    } catch (err) {
        if (statusEl) statusEl.innerHTML = `<span style="color:#ef4444;">Photo upload failed: ${err.message}</span>`;
        throw err;
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = '📷 Change DP'; }
    }
}

async function uploadMetaProfilePhoto(event) {
    openMetaDpCropper(event);
}

async function saveMetaBusinessProfile() {
    const btn = document.getElementById('meta-prof-save-btn');
    const statusEl = document.getElementById('meta-profile-status');
    if (btn) { btn.disabled = true; btn.innerText = 'Saving to Meta...'; }
    try {
        const web1 = document.getElementById('meta-prof-website').value.trim();
        const web2 = (document.getElementById('meta-prof-website2')?.value || '').trim();
        const websites = [web1, web2].filter(Boolean);
        const payload = {
            about: document.getElementById('meta-prof-about').value.trim(),
            description: document.getElementById('meta-prof-desc').value.trim(),
            address: document.getElementById('meta-prof-address').value.trim(),
            email: document.getElementById('meta-prof-email').value.trim(),
            vertical: document.getElementById('meta-prof-vertical').value,
            websites
        };
        const res = await fetch('/api/admin/meta-profile', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Meta update failed');
        if (data.profile) applyMetaProfileToForm(data.profile, null);
        if (statusEl) statusEl.innerHTML = '<span style="color:#00a884;font-weight:700;">✅ Saved & verified directly on Meta WhatsApp!</span>';
    } catch (err) {
        if (statusEl) statusEl.innerHTML = `<span style="color:#ef4444;">Failed: ${err.message}</span>`;
        alert('Meta update failed: ' + err.message);
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = '🚀 Save to Meta'; }
    }
}

async function loadAlertSettings() {
    try {
        const res = await fetch('/api/admin/alerts/config');
        const data = await res.json();
        if (!data.success) return;
        const c = data.config || {};
        document.getElementById('alert-email-input').value = c.email || '';
        document.getElementById('alert-phone-input').value = c.whatsappNumber || '';
        document.getElementById('alert-enabled-toggle').checked = c.enabled !== false;
        const salesPhoneEl = document.getElementById('sales-alert-phone-input');
        if (salesPhoneEl) salesPhoneEl.value = c.salesWhatsappNumber || '';
        const salesEmailEl = document.getElementById('sales-alert-email-input');
        if (salesEmailEl) salesEmailEl.value = c.salesEmail || '';
        const salesToggleEl = document.getElementById('sales-alert-enabled-toggle');
        if (salesToggleEl) salesToggleEl.checked = c.salesEnabled !== false;
        const urgentToggleEl = document.getElementById('urgent-lead-alert-toggle');
        if (urgentToggleEl) urgentToggleEl.checked = c.urgentLeadAlertEnabled !== false;
        const badge = document.getElementById('alert-smtp-badge');
        if (badge) {
            badge.innerText = c.hasSmtpPass ? '✅ Configured' : '⚠️ Needs App Password';
            badge.style.color = c.hasSmtpPass ? '#00a884' : '#d97706';
        }
        renderRecentAlertsLog(data.recent || []);
    } catch (e) {}
}

async function loadSecuritySettings() {
    const statusEl = document.getElementById('sec-pin-status');
    if (statusEl) statusEl.innerText = '';
    ['sec-current-pin', 'sec-new-pin', 'sec-confirm-pin'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    const summaryEl = document.getElementById('sec-recovery-summary');
    if (!summaryEl) return;
    try {
        const res = await fetch('/api/admin/alerts/config');
        const data = await res.json();
        if (data.success && data.config) {
            const c = data.config;
            summaryEl.innerHTML =
                `📧 Email: <strong>${c.email || 'Auto from Meta Profile (not set)'}</strong><br>` +
                `💬 WhatsApp: <strong>${c.whatsappNumber || 'Not set yet'}</strong>`;
        }
    } catch (e) {}
}

async function changeAdminPin() {
    const currentPin = (document.getElementById('sec-current-pin')?.value || '').trim();
    const newPin = (document.getElementById('sec-new-pin')?.value || '').trim();
    const confirmPin = (document.getElementById('sec-confirm-pin')?.value || '').trim();
    const statusEl = document.getElementById('sec-pin-status');
    const btn = document.getElementById('sec-save-pin-btn');

    if (!/^\d{6}$/.test(currentPin)) {
        if (statusEl) { statusEl.style.color = '#ef4444'; statusEl.innerText = 'Please enter your current 6-digit PIN.'; }
        return;
    }
    if (!/^\d{6}$/.test(newPin)) {
        if (statusEl) { statusEl.style.color = '#ef4444'; statusEl.innerText = 'New PIN must be exactly 6 digits.'; }
        return;
    }
    if (newPin !== confirmPin) {
        if (statusEl) { statusEl.style.color = '#ef4444'; statusEl.innerText = 'New PIN and Confirm PIN do not match.'; }
        return;
    }

    if (btn) { btn.disabled = true; btn.innerText = 'Updating PIN...'; }
    if (statusEl) { statusEl.style.color = 'var(--text-secondary)'; statusEl.innerText = 'Saving new PIN securely...'; }

    try {
        const res = await fetch('/api/admin/security/change-pin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ currentPin, newPin })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) throw new Error(data.error || 'Failed to update PIN.');
        ['sec-current-pin', 'sec-new-pin', 'sec-confirm-pin'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
        if (statusEl) { statusEl.style.color = '#00a884'; statusEl.innerText = '✅ 6-digit PIN updated and saved permanently!'; }
    } catch (err) {
        if (statusEl) { statusEl.style.color = '#ef4444'; statusEl.innerText = err.message || 'PIN update failed.'; }
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = '🔐 Update 6-Digit PIN'; }
    }
}

// ============================================
// Native iPhone / Mobile Keyboard Viewport Fix (Like Native WhatsApp)
// Keeps contact header + chat messages AND modal inputs/Save button visible cleanly above keyboard
// ============================================
(function initIosKeyboardViewportFix() {
    let baselineHeight = window.innerHeight;

    function isAnyModalOpen() {
        const overlays = document.querySelectorAll('.modal-overlay');
        for (const el of overlays) {
            if (window.getComputedStyle(el).display !== 'none') return true;
        }
        return false;
    }

    function syncMobileKeyboardViewport() {
        if (window.innerWidth > 768) {
            document.body.classList.remove('ios-keyboard-open');
            document.body.classList.remove('modal-keyboard-open');
            return;
        }
        const vv = window.visualViewport;
        if (!vv) return;

        if (vv.height > baselineHeight) baselineHeight = vv.height;
        const heightDiff = Math.max(window.innerHeight, baselineHeight) - vv.height;
        const isChatOpen = document.body.classList.contains('in-chat-view');
        const activeEl = document.activeElement;
        const activeTag = (activeEl && activeEl.tagName) ? activeEl.tagName.toUpperCase() : '';
        const isInputFocused = activeTag === 'INPUT' || activeTag === 'TEXTAREA';
        const isModalInputFocused = isInputFocused && Boolean(activeEl && activeEl.closest('.modal-overlay'));
        const kbActuallyOpen = heightDiff > 110 || (isInputFocused && heightDiff > 60);

        const chatKbOpen = isChatOpen && !isAnyModalOpen() && kbActuallyOpen;
        const modalKbOpen = (isModalInputFocused || (isAnyModalOpen() && kbActuallyOpen));

        document.documentElement.style.setProperty('--vv-height', `${Math.round(vv.height)}px`);
        document.documentElement.style.setProperty('--vv-top', `${Math.round(vv.offsetTop)}px`);
        document.body.classList.toggle('ios-keyboard-open', chatKbOpen);
        document.body.classList.toggle('modal-keyboard-open', modalKbOpen);

        if (chatKbOpen) {
            window.scrollTo(0, 0);
            const chatWin = document.getElementById('chat-window');
            if (chatWin) {
                requestAnimationFrame(() => {
                    chatWin.scrollTop = chatWin.scrollHeight;
                });
            }
        }
        if (modalKbOpen && activeEl && typeof activeEl.scrollIntoView === 'function') {
            window.scrollTo(0, 0);
            requestAnimationFrame(() => {
                activeEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
            });
        }
    }

    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', syncMobileKeyboardViewport);
        window.visualViewport.addEventListener('scroll', syncMobileKeyboardViewport);
    }
    window.addEventListener('orientationchange', () => {
        setTimeout(() => {
            baselineHeight = window.innerHeight;
            syncMobileKeyboardViewport();
        }, 300);
    });

    function bindMobileInputFocusHelpers() {
        const replyInput = document.getElementById('admin-reply-input');
        if (replyInput) {
            replyInput.addEventListener('focus', () => {
                setTimeout(syncMobileKeyboardViewport, 120);
                setTimeout(syncMobileKeyboardViewport, 350);
            });
            replyInput.addEventListener('blur', () => {
                setTimeout(() => {
                    document.body.classList.remove('ios-keyboard-open');
                    window.scrollTo(0, 0);
                }, 120);
            });
        }

        // Keep Post-Call & Edit CRM textareas/inputs visible right above mobile keyboard
        document.addEventListener('focusin', (e) => {
            const target = e.target;
            if (!target || !target.closest('.modal-overlay')) return;
            const tag = (target.tagName || '').toUpperCase();
            if (tag === 'INPUT' || tag === 'TEXTAREA') {
                setTimeout(syncMobileKeyboardViewport, 100);
                setTimeout(syncMobileKeyboardViewport, 320);
            }
        });
        document.addEventListener('focusout', (e) => {
            const target = e.target;
            if (!target || !target.closest('.modal-overlay')) return;
            setTimeout(() => {
                const nowActive = document.activeElement;
                if (!nowActive || !nowActive.closest('.modal-overlay') || !['INPUT', 'TEXTAREA'].includes((nowActive.tagName || '').toUpperCase())) {
                    document.body.classList.remove('modal-keyboard-open');
                    window.scrollTo(0, 0);
                }
            }, 140);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindMobileInputFocusHelpers);
    } else {
        bindMobileInputFocusHelpers();
    }
})();

function renderRecentAlertsLog(alerts) {
    const logEl = document.getElementById('recent-alerts-log');
    if (!logEl) return;
    if (!alerts || alerts.length === 0) {
        logEl.innerHTML = '<div style="color:var(--text-secondary);">No alerts or notifications recorded yet.</div>';
        return;
    }
    logEl.innerHTML = alerts.map(a => {
        const t = a.timestamp ? new Date(a.timestamp).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : '';
        const isSales = String(a.category || '').toUpperCase() === 'SALES';
        const catColor = isSales ? '#059669' : '#ef4444';
        const sysLabel = a.systemName ? `<span style="font-size:0.68rem;padding:1px 6px;border-radius:999px;background:rgba(100,116,139,0.14);color:var(--text-secondary);font-weight:600;margin-left:4px;">${escapeHtmlSafe(a.systemName)}</span>` : '';
        return `
            <div style="padding:8px 10px;border-radius:8px;border:1px solid var(--border-color);background:var(--bg-primary);">
                <div style="display:flex;justify-content:space-between;gap:8px;font-weight:700;">
                    <span style="color:${catColor};">[${escapeHtmlSafe(a.category || 'ALERT')}] ${escapeHtmlSafe(a.title || '')}${sysLabel}</span>
                    <span style="color:var(--text-secondary);font-weight:400;white-space:nowrap;">${t}</span>
                </div>
                <div style="color:var(--text-primary);margin-top:2px;">${escapeHtmlSafe(a.message || '')}</div>
                <div style="color:var(--text-secondary);margin-top:3px;font-size:0.7rem;">📧 ${escapeHtmlSafe(a.emailStatus || '-')} &nbsp;|&nbsp; 💬 ${escapeHtmlSafe(a.whatsappStatus || '-')}</div>
            </div>
        `;
    }).join('');
}

async function saveAlertSettings(silent = false) {
    try {
        const email = document.getElementById('alert-email-input').value.trim();
        const whatsappNumber = document.getElementById('alert-phone-input').value.trim();
        const smtpPass = document.getElementById('alert-smtp-pass-input').value.trim();
        const enabled = document.getElementById('alert-enabled-toggle').checked;
        const salesWhatsappNumber = (document.getElementById('sales-alert-phone-input')?.value || '').trim();
        const salesEmail = (document.getElementById('sales-alert-email-input')?.value || '').trim();
        const salesEnabled = document.getElementById('sales-alert-enabled-toggle')?.checked !== false;
        const urgentLeadAlertEnabled = document.getElementById('urgent-lead-alert-toggle')?.checked !== false;
        const res = await fetch('/api/admin/alerts/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                email,
                whatsappNumber,
                salesEmail,
                salesWhatsappNumber,
                smtpUser: email,
                smtpPass,
                enabled,
                salesEnabled,
                urgentLeadAlertEnabled
            })
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Save failed');
        document.getElementById('alert-smtp-pass-input').value = '';
        await loadAlertSettings();
        if (!silent) alert('Alert settings saved!');
        return true;
    } catch (err) {
        if (!silent) alert('Failed to save alert settings: ' + err.message);
        return false;
    }
}

async function sendTestSystemAlert(targetType = 'system') {
    const isSales = targetType === 'sales';
    const btn = document.getElementById(isSales ? 'sales-alert-test-btn' : 'alert-test-btn');
    const origText = isSales ? '🧪 Send Test Payment / Sales Alert' : '🧪 Send Test Error Alert';
    if (btn) { btn.disabled = true; btn.innerText = 'Sending...'; }
    try {
        // Auto-save any newly entered contacts before sending test
        await saveAlertSettings(true);
        const res = await fetch('/api/admin/alerts/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: isSales ? 'sales' : 'system' })
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Test failed');
        renderRecentAlertsLog(data.recent || []);
        const r = data.result || {};
        alert(
            `${isSales ? 'Test Payment / Sales Alert' : 'Test System Error Alert'} Result:\n\n` +
            `📧 Email: ${r.email?.sent ? 'Sent!' : 'Not sent (' + (r.email?.reason || 'error') + ')'}\n` +
            `💬 WhatsApp: ${r.whatsapp?.sent ? 'Sent!' : 'Not sent (' + (r.whatsapp?.reason || 'error') + ')'}`
        );
    } catch (err) {
        alert('Test alert error: ' + err.message);
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = origText; }
    }
}

async function sendTestSalesAlert() {
    return sendTestSystemAlert('sales');
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadSavedWallpaper);
} else {
    loadSavedWallpaper();
}

window.openForgotPinView = openForgotPinView;
window.closeForgotPinView = closeForgotPinView;
window.requestForgotPinOtp = requestForgotPinOtp;
window.submitForgotPinReset = submitForgotPinReset;
window.changeAdminPin = changeAdminPin;
window.loadSecuritySettings = loadSecuritySettings;
window.openSettingsModal = openSettingsModal;
window.closeSettingsModal = closeSettingsModal;
window.switchSettingsTab = switchSettingsTab;
window.selectWallpaperColor = selectWallpaperColor;
window.clearWallpaperImage = clearWallpaperImage;
window.handleWallpaperUpload = handleWallpaperUpload;
window.previewWallpaperChanges = previewWallpaperChanges;
window.saveWallpaperSettings = saveWallpaperSettings;
window.sendTestSalesAlert = sendTestSalesAlert;
window.resetWallpaperToDefault = resetWallpaperToDefault;
window.loadMetaBusinessProfile = loadMetaBusinessProfile;
window.saveMetaBusinessProfile = saveMetaBusinessProfile;
window.uploadMetaProfilePhoto = uploadMetaProfilePhoto;
window.openMetaDpCropper = openMetaDpCropper;
window.closeMetaDpCropper = closeMetaDpCropper;
window.updateMetaDpZoom = updateMetaDpZoom;
window.fitMetaDpToCircle = fitMetaDpToCircle;
window.fillMetaDpCircle = fillMetaDpCircle;
window.setMetaDpBg = setMetaDpBg;
window.confirmAndUploadMetaDp = confirmAndUploadMetaDp;
window.saveAlertSettings = saveAlertSettings;
window.sendTestSystemAlert = sendTestSystemAlert;
window.onLeadSearchInput = onLeadSearchInput;
window.clearLeadSearch = clearLeadSearch;
window.setLeadCallStatus = setLeadCallStatus;
window.openExportExcelModal = openExportExcelModal;
window.closeExportExcelModal = closeExportExcelModal;
window.exportLeadsToExcel = exportLeadsToExcel;
window.showAdsPanel = showAdsPanel;
window.hideAdsPanel = hideAdsPanel;
window.switchCampaignTab = switchCampaignTab;
window.fetchAdCampaigns = fetchAdCampaigns;
window.fetchConnectedAccounts = fetchConnectedAccounts;
window.openNewCampaignModal = openNewCampaignModal;
window.closeCampaignModal = closeCampaignModal;
window.editCampaignDraft = editCampaignDraft;
window.editLiveCampaign = editLiveCampaign;
window.updatePlacementIgStatus = updatePlacementIgStatus;
window.validateWelcomeMessage = validateWelcomeMessage;
window.validateCampaignCreativeFields = validateCampaignCreativeFields;
window.validateBudgetField = validateBudgetField;
window.validateAgeRange = validateAgeRange;
window.validateLocationConflicts = validateLocationConflicts;
window.validateCampaignForm = validateCampaignForm;
window.approveCampaign = approveCampaign;
window.deleteCampaignDraft = deleteCampaignDraft;
window.publishCampaign = publishCampaign;
window.toggleCampaignStatus = toggleCampaignStatus;
function initNotificationButton() {
    const btn = document.getElementById('enable-notif-btn');
    if (!btn) return;
    if ('Notification' in window && Notification.permission === 'default') {
        btn.style.display = 'inline-flex';
    } else {
        btn.style.display = 'none';
    }
}

async function requestAppNotifications() {
    if (!('Notification' in window)) return;
    try {
        const perm = await Notification.requestPermission();
        const btn = document.getElementById('enable-notif-btn');
        if (btn && perm !== 'default') {
            btn.style.display = 'none';
        }
        if (perm === 'granted') {
            renderLeads(); // Immediately apply app icon badge
        }
    } catch (err) {
        console.warn('Notification permission error:', err);
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initNotificationButton);
} else {
    initNotificationButton();
}

// ============================================
// CRM Pipeline Dashboard Panel Logic (Live Auto-Sync)
// ============================================
function toggleCrmPanel() {
    const panel = document.getElementById('crm-panel');
    if (!panel) return;
    const isVisible = panel.style.display === 'flex' ||
        (window.getComputedStyle(panel).display !== 'none' && panel.style.display !== 'none');
    if (isVisible) {
        hideCrmPanel();
    } else {
        showCrmPanel();
    }
}

function showCrmPanel(initialFilter) {
    if (initialFilter === 'ALL') {
        crmSourceTab = 'ALL';
        crmFilter = 'ALL';
        crmPriorityFilter = 'ALL';
        syncCrmToolbarControls();
    } else if (initialFilter) {
        setCrmFilter(initialFilter, true);
    }
    switchMainPanel('crm');
    renderCrmPanel(true);
    fetchLeads(true);
}

function hideCrmPanel() {
    if (currentLeadId) {
        switchMainPanel('detail');
    } else {
        switchMainPanel('empty');
    }
}

function syncCrmToolbarControls() {
    ['ALL', 'AD', 'WHATSAPP', 'MANUAL'].forEach((tab) => {
        const el = document.getElementById(`crm-src-${tab}`);
        if (el) el.classList.toggle('active', tab === crmSourceTab);
    });
    const stageKeys = ['ALL', ...CRM_STAGES.map((s) => s.key)];
    stageKeys.forEach((k) => {
        const pill = document.getElementById(`crm-stage-${k}`);
        if (pill) pill.classList.toggle('active', k === crmFilter);
    });
    const prioSel = document.getElementById('crm-priority-select');
    if (prioSel && prioSel.value !== crmPriorityFilter) prioSel.value = crmPriorityFilter;
    ['ALL', 'HIGH', 'MEDIUM', 'LOW'].forEach((p) => {
        const tab = document.getElementById(`crm-prio-tab-${p}`);
        if (tab) tab.classList.toggle('active', p === crmPriorityFilter);
    });
    const sortSel = document.getElementById('crm-sort-select');
    if (sortSel && sortSel.value !== crmSortMode) sortSel.value = crmSortMode;
    const monthSel = document.getElementById('crm-month-select');
    if (monthSel && monthSel.value !== crmMonthFilter) monthSel.value = crmMonthFilter;
}

function setCrmSourceTab(tab, skipRender = false) {
    crmSourceTab = ['ALL', 'AD', 'WHATSAPP', 'MANUAL'].includes(tab) ? tab : 'ALL';
    syncCrmToolbarControls();
    if (!skipRender) renderCrmPanel(true);
}

function setCrmFilter(filterType, skipRender = false) {
    const raw = String(filterType || 'ALL').toUpperCase();
    // Map legacy navbar/shortcut filters cleanly to Pipeline Stage or Priority dropdown
    if (raw === 'HIGH' || raw === 'MEDIUM' || raw === 'LOW') {
        crmPriorityFilter = raw;
        crmFilter = 'ALL';
    } else if (raw === 'NOT_CALLED') {
        crmFilter = 'NEW_LEAD';
    } else if (raw === 'NOT_TAKEN') {
        crmFilter = 'CALLED_NO_RESPONSE';
    } else if (raw === 'CALLED') {
        crmFilter = 'CONTACTED';
    } else if (raw === 'ALL' || CRM_STAGE_MAP[raw]) {
        crmFilter = raw;
    } else {
        crmFilter = 'ALL';
    }
    syncCrmToolbarControls();
    if (!skipRender) renderCrmPanel(true);
}

function onCrmPriorityChange(val) {
    crmPriorityFilter = ['ALL', 'HIGH', 'MEDIUM', 'LOW'].includes(val) ? val : 'ALL';
    syncCrmToolbarControls();
    renderCrmPanel(true);
}

function onCrmMonthChange(val) {
    crmMonthFilter = val || 'ALL';
    renderCrmPanel(true);
}

function onCrmSearchInput(val) {
    crmSearchQuery = (val || '').trim();
    const clearBtn = document.getElementById('crm-search-clear');
    if (clearBtn) clearBtn.style.display = crmSearchQuery ? 'inline-flex' : 'none';
    renderCrmPanel(true);
}

function clearCrmSearch() {
    crmSearchQuery = '';
    const input = document.getElementById('crm-search-input');
    const clearBtn = document.getElementById('crm-search-clear');
    if (input) input.value = '';
    if (clearBtn) clearBtn.style.display = 'none';
    renderCrmPanel(true);
}

function onCrmSortChange(val) {
    crmSortMode = val || 'RECENT';
    renderCrmPanel(true);
}

function formatCrmAddedDate(iso) {
    if (!iso) return { date: '-', time: '' };
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return { date: '-', time: '' };
    const date = d.toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });
    const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();
    return { date, time };
}

function getLeadMonthKey(lead) {
    const raw = lead?.created_at || lead?.updated_at;
    if (!raw) return '';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatMonthLabel(monthKey) {
    const [y, m] = String(monthKey || '').split('-');
    if (!y || !m) return monthKey;
    const d = new Date(Number(y), Number(m) - 1, 1);
    return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

function renderCrmPanel(forceRender = false) {
    const tbody = document.getElementById('crm-table-body');
    const mobileList = document.getElementById('crm-mobile-list');
    if (!tbody || !mobileList) return;

    const leads = Array.isArray(allLeadsCache) ? allLeadsCache : [];
    syncCrmToolbarControls();
    renderTodaysFollowups(leads);

    // 1. Source Tab counts across all leads
    const srcCounts = { ALL: leads.length, AD: 0, WHATSAPP: 0, MANUAL: 0 };
    const monthSet = new Set();
    leads.forEach((lead) => {
        const cat = getLeadSourceCategory(lead);
        srcCounts[cat] = (srcCounts[cat] || 0) + 1;
        const mk = getLeadMonthKey(lead);
        if (mk) monthSet.add(mk);
    });

    const setElText = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.innerText = val;
    };
    setElText('crm-src-count-ALL', srcCounts.ALL);
    setElText('crm-src-count-AD', srcCounts.AD);
    setElText('crm-src-count-WHATSAPP', srcCounts.WHATSAPP);
    setElText('crm-src-count-MANUAL', srcCounts.MANUAL);

    // Populate Month selector cleanly without disturbing open dropdown
    const sortedMonths = Array.from(monthSet).sort((a, b) => b.localeCompare(a));
    const monthsKey = sortedMonths.join(',');
    const monthSel = document.getElementById('crm-month-select');
    if (monthSel && monthsKey !== lastCrmMonthsKey) {
        lastCrmMonthsKey = monthsKey;
        const prevVal = crmMonthFilter;
        monthSel.innerHTML = `<option value="ALL">All Months</option>` +
            sortedMonths.map((mk) => `<option value="${mk}">${escapeHtmlSafe(formatMonthLabel(mk))}</option>`).join('');
        monthSel.value = sortedMonths.includes(prevVal) ? prevVal : 'ALL';
        crmMonthFilter = monthSel.value;
    }

    // 2. Scope by Source Tab first so stage pill counts reflect active source tab
    const sourceScoped = crmSourceTab === 'ALL'
        ? leads
        : leads.filter((l) => getLeadSourceCategory(l) === crmSourceTab);

    // 3. Stage Pill counts within active source tab
    const stageCounts = { ALL: sourceScoped.length };
    CRM_STAGES.forEach((s) => { stageCounts[s.key] = 0; });
    sourceScoped.forEach((lead) => {
        const st = getLeadCrmStage(lead);
        stageCounts[st] = (stageCounts[st] || 0) + 1;
    });

    setElText('crm-stage-cnt-ALL', stageCounts.ALL);
    CRM_STAGES.forEach((s) => {
        setElText(`crm-stage-cnt-${s.key}`, stageCounts[s.key] || 0);
    });

    // Skip rebuilding table rows during silent 3-second poll if user currently has an inline stage dropdown focused
    const activeEl = document.activeElement;
    if (!forceRender && activeEl && activeEl.classList && activeEl.classList.contains('crm-stage-select')) {
        return;
    }

    // 4. Filter by Stage first so Priority section counts reflect current source + stage
    let stageScoped = [...sourceScoped];
    if (crmFilter !== 'ALL') {
        stageScoped = stageScoped.filter((l) => getLeadCrmStage(l) === crmFilter);
    }

    const prioCounts = { ALL: stageScoped.length, HIGH: 0, MEDIUM: 0, LOW: 0 };
    stageScoped.forEach((l) => {
        if (isLeadSpam(l)) return;
        const s = getLeadScore(l);
        if (s >= 75) prioCounts.HIGH++;
        else if (s >= 45) prioCounts.MEDIUM++;
        else prioCounts.LOW++;
    });
    setElText('crm-prio-cnt-ALL', prioCounts.ALL);
    setElText('crm-prio-cnt-HIGH', prioCounts.HIGH);
    setElText('crm-prio-cnt-MEDIUM', prioCounts.MEDIUM);
    setElText('crm-prio-cnt-LOW', prioCounts.LOW);

    let filtered = [...stageScoped];
    if (crmPriorityFilter !== 'ALL') {
        filtered = filtered.filter((l) => {
            if (isLeadSpam(l)) return false;
            const s = getLeadScore(l);
            if (crmPriorityFilter === 'HIGH') return s >= 75;
            if (crmPriorityFilter === 'MEDIUM') return s >= 45 && s < 75;
            if (crmPriorityFilter === 'LOW') return s < 45;
            return true;
        });
    }

    if (crmMonthFilter && crmMonthFilter !== 'ALL') {
        filtered = filtered.filter((l) => getLeadMonthKey(l) === crmMonthFilter);
    }

    if (crmSearchQuery) {
        const q = crmSearchQuery.toLowerCase();
        filtered = filtered.filter((l) => {
            const stLabel = CRM_STAGE_MAP[getLeadCrmStage(l)]?.label || '';
            const hay = `${l.customer_name || ''} ${l.phone_number || ''} ${formatDisplayPhone(l.phone_number)} ${l.email || ''} ${l.location || ''} ${l.business_type || ''} ${l.service_required || ''} ${l.budget || ''} ${l.timeline || ''} ${l.source || ''} ${l.last_message || ''} ${l.crm_notes || ''} ${stLabel}`.toLowerCase();
            return hay.includes(q);
        });
    }

    // 5. Sort
    filtered.sort((a, b) => {
        if (crmSortMode === 'NEWEST') {
            return new Date(b.created_at || b.updated_at || 0) - new Date(a.created_at || a.updated_at || 0);
        }
        if (crmSortMode === 'SCORE_DESC') {
            const diff = getLeadScore(b) - getLeadScore(a);
            if (diff !== 0) return diff;
            return new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0);
        }
        if (crmSortMode === 'NAME_ASC') {
            const an = String(a.customer_name || 'zzz').toLowerCase();
            const bn = String(b.customer_name || 'zzz').toLowerCase();
            return an.localeCompare(bn);
        }
        // Default: RECENT (latest activity first)
        return new Date(b.updated_at || b.created_at || 0) - new Date(a.updated_at || a.created_at || 0);
    });

    setElText('crm-showing-count', `${filtered.length} ${filtered.length === 1 ? 'Lead' : 'Leads'}`);

    // Preserve scroll position across silent refreshes
    const crmPanel = document.getElementById('crm-panel');
    const prevPanelScroll = crmPanel ? crmPanel.scrollTop : 0;

    if (filtered.length === 0) {
        const emptyMsg = leads.length === 0
            ? 'No leads yet. Incoming WhatsApp messages and ad leads automatically appear here.'
            : 'No leads match your selected stage, priority, or search filter.';
        tbody.innerHTML = `<tr><td colspan="6" style="padding: 2.75rem; text-align: center; color: var(--text-secondary);">${emptyMsg}</td></tr>`;
        mobileList.innerHTML = `<div style="padding: 2.5rem 1rem; text-align: center; color: var(--text-secondary); font-size: 0.9rem;">${emptyMsg}</div>`;
        return;
    }

    const sourceLabels = {
        META_CTWA_AD: 'Meta Ad',
        META_LEAD_AD: 'Meta Ad',
        META_AD: 'Meta Ad',
        MANUAL: 'Manual',
        PHONE_CALL: 'Phone Call',
        WALK_IN: 'Walk-In',
        REFERRAL: 'Referral',
        WEBSITE: 'Website',
        WHATSAPP: 'WhatsApp',
        ORGANIC_WHATSAPP: 'WhatsApp'
    };

    const userIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor" style="width:14px;height:14px;color:var(--text-secondary);flex-shrink:0;"><path stroke-linecap="round" stroke-linejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0A17.933 17.933 0 0112 21.75c-2.676 0-5.216-.584-7.499-1.632z"/></svg>`;
    const phoneIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor" style="width:13px;height:13px;color:var(--text-secondary);flex-shrink:0;"><path stroke-linecap="round" stroke-linejoin="round" d="M2.25 6.75c0 8.284 6.716 15 15 15h2.25a2.25 2.25 0 002.25-2.25v-1.372c0-.516-.351-.966-.852-1.091l-4.423-1.106c-.44-.11-.902.055-1.173.417l-.97 1.293c-.282.376-.769.542-1.21.38a12.035 12.035 0 01-7.143-7.143c-.162-.441.004-.928.38-1.21l1.293-.97c.363-.271.527-.734.417-1.173L6.963 3.102a1.125 1.125 0 00-1.091-.852H4.5A2.25 2.25 0 002.25 4.5v2.25z"/></svg>`;
    const pinIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor" style="width:12px;height:12px;flex-shrink:0;"><path stroke-linecap="round" stroke-linejoin="round" d="M15 10.5a3 3 0 11-6 0 3 3 0 016 0z"/><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1115 0z"/></svg>`;
    const tagIconSvg = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor" style="width:12px;height:12px;flex-shrink:0;"><path stroke-linecap="round" stroke-linejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z"/><path stroke-linecap="round" stroke-linejoin="round" d="M6 6h.008v.008H6V6z"/></svg>`;
    const chatBtnSvg = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:13px;height:13px;"><path stroke-linecap="round" stroke-linejoin="round" d="M8.625 12a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H8.25m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0H12m4.125 0a.375.375 0 11-.75 0 .375.375 0 01.75 0zm0 0h-.375M21 12c0 4.556-4.03 8.25-9 8.25a9.764 9.764 0 01-2.555-.337A5.972 5.972 0 015.41 20.97a5.969 5.969 0 01-.474-.065 4.48 4.48 0 00.978-2.025c.09-.457-.133-.901-.467-1.226C3.93 16.178 3 14.189 3 12c0-4.556 4.03-8.25 9-8.25s9 3.694 9 8.25z"/></svg>`;
    const callBtnSvg = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:13px;height:13px;"><path stroke-linecap="round" stroke-linejoin="round" d="M2.25 6.75c0 8.284 6.716 15 15 15h2.25a2.25 2.25 0 002.25-2.25v-1.372c0-.516-.351-.966-.852-1.091l-4.423-1.106c-.44-.11-.902.055-1.173.417l-.97 1.293c-.282.376-.769.542-1.21.38a12.035 12.035 0 01-7.143-7.143c-.162-.441.004-.928.38-1.21l1.293-.97c.363-.271.527-.734.417-1.173L6.963 3.102a1.125 1.125 0 00-1.091-.852H4.5A2.25 2.25 0 002.25 4.5v2.25z"/></svg>`;
    const editBtnSvg = `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" style="width:13px;height:13px;"><path stroke-linecap="round" stroke-linejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0115.75 21H5.25A2.25 2.25 0 013 18.75V8.25A2.25 2.25 0 015.25 6H10"/></svg>`;

    const rowsHtml = [];
    const cardsHtml = [];

    filtered.forEach((lead, idx) => {
        const rowNum = idx + 1;
        const score = getLeadScore(lead);
        const meta = getScoreMeta(score);
        const spam = isLeadSpam(lead);
        const stageKey = getLeadCrmStage(lead);
        const stageMeta = CRM_STAGE_MAP[stageKey] || CRM_STAGES[0];

        const safeId = escapeHtmlSafe(lead.id);
        const safeName = escapeHtmlSafe(lead.customer_name || 'Unknown');
        const displayPhone = formatDisplayPhone(lead.phone_number);
        const dialTel = formatDialablePhone(lead.phone_number);
        const added = formatCrmAddedDate(lead.created_at || lead.updated_at);

        const prioRibbonHtml = spam
            ? `<span class="crm-priority-ribbon prio-spam">SPAM</span>`
            : `<span class="crm-priority-ribbon ${meta.tier === 'HIGH' ? 'prio-high' : (meta.tier === 'MEDIUM' ? 'prio-medium' : 'prio-low')}" title="Lead Score: ${score}/100">${meta.tier}</span>`;
        const scoreSubHtml = '';

        const srcText = sourceLabels[String(lead.source || '').toUpperCase()] || 'WhatsApp';
        const srcBadgeColor = getLeadSourceCategory(lead) === 'AD'
            ? 'background: rgba(37,99,235,0.1); color: #2563eb;'
            : (getLeadSourceCategory(lead) === 'MANUAL'
                ? 'background: rgba(100,116,139,0.14); color: var(--text-secondary);'
                : 'background: rgba(16,185,129,0.12); color: #059669;');
        const sourcePillHtml = `<span style="font-size: 0.65rem; ${srcBadgeColor} padding: 1px 6px; border-radius: 4px; font-weight: 700;">${escapeHtmlSafe(srcText)}</span>`;
        const unreadBadgeHtml = Number(lead.unread_count || 0) > 0
            ? `<span style="background: #25d366; color: #fff; font-size: 0.65rem; font-weight: 700; padding: 1px 6px; border-radius: 999px;">${lead.unread_count} new</span>`
            : '';

        const stageOptionsHtml = CRM_STAGES.map((st) =>
            `<option value="${st.key}" ${st.key === stageKey ? 'selected' : ''}>${escapeHtmlSafe(st.label)}</option>`
        ).join('');
        const stageSelectHtml = `
            <select class="crm-stage-select ${stageMeta.cssClass}" onchange="updateCrmStage('${safeId}', this.value, this)" aria-label="Pipeline Stage">
                ${stageOptionsHtml}
            </select>
        `;

        const bizLineHtml = lead.business_type
            ? `<div class="crm-meta-biz">${escapeHtmlSafe(lead.business_type)}</div>`
            : `<div class="crm-meta-biz" style="opacity: 0.55; font-weight: 500;">No Business Info</div>`;
        const locLineHtml = `<div class="crm-meta-line" style="display:flex;align-items:center;gap:4px;">${pinIconSvg}<span>${escapeHtmlSafe(lead.location || 'No Location')}</span></div>`;
        const typeParts = [];
        if (lead.service_required) typeParts.push(lead.service_required);
        if (lead.budget) typeParts.push(lead.budget);
        if (lead.timeline) typeParts.push(lead.timeline);
        const typeLineHtml = `<div class="crm-meta-line" style="display:flex;align-items:center;gap:4px;">${tagIconSvg}<span>${escapeHtmlSafe(typeParts.length ? typeParts.join(' · ') : 'General Enquiry')}</span></div>`;

        const msgQuoteHtml = lead.last_message
            ? `<div class="crm-msg-quote" title="${escapeHtmlSafe(lead.last_message)}">&ldquo;${escapeHtmlSafe(lead.last_message)}&rdquo;</div>`
            : `<div class="crm-msg-quote" style="color: var(--text-secondary); opacity: 0.7;">No messages yet</div>`;
        const notesLineHtml = lead.crm_notes
            ? `<div class="crm-meta-line" style="color: #0284c7; margin-top: 4px; font-weight: 500;">Note: ${escapeHtmlSafe(lead.crm_notes)}</div>`
            : (lead.service_required ? `<div class="crm-meta-line" style="margin-top: 4px;">Type: ${escapeHtmlSafe(lead.service_required)}</div>` : '');

        const actionsHtml = `
            <div class="crm-row-actions">
                <button type="button" class="crm-mini-btn chat-btn" onclick="event.stopPropagation(); openChatFromCrm('${safeId}')" title="Open WhatsApp Chat">${chatBtnSvg}<span>Chat</span></button>
                ${dialTel ? `<a href="tel:${escapeHtmlSafe(dialTel)}" onclick="trackOutgoingCall('${safeId}', event)" class="crm-mini-btn call-btn" title="Call ${escapeHtmlSafe(dialTel)}">${callBtnSvg}</a>` : ''}
                <button type="button" class="crm-mini-btn" onclick="event.stopPropagation(); openCrmEditModal('${safeId}')" title="Edit Lead">${editBtnSvg}</button>
            </div>
        `;

        const fuInfo = getFollowupInfo(lead);
        const inlineFuBadgeHtml = fuInfo
            ? `<div class="crm-inline-fu-pill ${fuInfo.isOverdue ? 'is-overdue' : ''}">⏰ ${escapeHtmlSafe(fuInfo.shortLabel)}</div>`
            : '';

        rowsHtml.push(`
            <tr onclick="if(!event.target.closest('select,button,a')) openCrmDetailModal('${safeId}')">
                <td>
                    <div style="font-weight: 700; font-size: 0.84rem; color: var(--text-secondary);">${rowNum}</div>
                    ${prioRibbonHtml}
                    ${scoreSubHtml}
                </td>
                <td style="white-space: nowrap;">
                    <div style="font-size: 0.82rem; font-weight: 600; color: var(--text-primary);">${escapeHtmlSafe(added.date)}</div>
                    ${added.time ? `<div style="font-size: 0.72rem; color: var(--text-secondary); margin-top: 2px;">${escapeHtmlSafe(added.time)}</div>` : ''}
                </td>
                <td>
                    <div class="crm-lead-name-link" onclick="event.stopPropagation(); openCrmDetailModal('${safeId}')">
                        ${userIconSvg}
                        <span>${safeName}</span>
                        ${unreadBadgeHtml}
                    </div>
                    <div class="crm-lead-sub-row">
                        ${phoneIconSvg}
                        <span style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace;">${escapeHtmlSafe(displayPhone)}</span>
                    </div>
                    <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 5px;">
                        ${sourcePillHtml}
                        ${lead.email ? `<span style="font-size: 0.72rem; color: var(--text-secondary);">${escapeHtmlSafe(lead.email)}</span>` : ''}
                    </div>
                </td>
                <td>
                    ${stageSelectHtml}
                    ${inlineFuBadgeHtml}
                    ${bizLineHtml}
                    ${locLineHtml}
                    ${typeLineHtml}
                </td>
                <td>
                    ${msgQuoteHtml}
                    ${notesLineHtml}
                </td>
                <td style="text-align: right; white-space: nowrap;">
                    ${actionsHtml}
                </td>
            </tr>
        `);

        const mobileScoreClass = spam ? 'prio-spam' : (meta.tier === 'HIGH' ? 'prio-high' : (meta.tier === 'MEDIUM' ? 'prio-medium' : 'prio-low'));
        const mobileScoreText = spam ? 'SPAM' : meta.tier;
        const mobileMetaLine = fuInfo
            ? `<span style="color: ${fuInfo.isOverdue ? '#dc2626' : '#d97706'}; font-weight: 700;">⏰ ${escapeHtmlSafe(fuInfo.compactLabel)}</span>`
            : `${escapeHtmlSafe(added.date.replace(/, \d{4}$/, ''))} · ${escapeHtmlSafe(srcText)}`;

        cardsHtml.push(`
            <div class="crm-mobile-row" onclick="openCrmDetailModal('${safeId}')">
                <div class="crm-mobile-row-idx">
                    <span class="crm-mobile-idx-num">${rowNum}</span>
                    <span class="crm-mobile-score-pill ${mobileScoreClass}" title="${spam ? 'Spam' : meta.label + ' Priority (' + score + '/100)'}">${mobileScoreText}</span>
                </div>
                <div class="crm-mobile-row-main">
                    <div class="crm-mobile-row-name">
                        <span>${safeName}</span>
                        ${unreadBadgeHtml}
                    </div>
                    <div class="crm-mobile-row-sub">${escapeHtmlSafe(displayPhone)}</div>
                </div>
                <div class="crm-mobile-row-right">
                    <span class="crm-mobile-stage-badge ${stageMeta.cssClass}">${escapeHtmlSafe(stageMeta.label)}</span>
                    <span class="crm-mobile-row-meta">${mobileMetaLine}</span>
                </div>
                <div class="crm-mobile-row-chev">›</div>
            </div>
        `);
    });

    tbody.innerHTML = rowsHtml.join('');
    mobileList.innerHTML = `
        <div class="crm-mobile-table-head">
            <span style="text-align: center;">#</span>
            <span>Lead</span>
            <span style="text-align: right;">Stage</span>
            <span></span>
        </div>
        ${cardsHtml.join('')}
    `;

    if (crmPanel) crmPanel.scrollTop = prevPanelScroll;
}

// ============================================
// Today's Follow-Ups Box Logic
// ============================================
let crmShowUpcomingFollowups = false;

function formatLocalDateInput(d) {
    const dt = d instanceof Date ? d : new Date(d);
    if (Number.isNaN(dt.getTime())) return '';
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function formatLocalTimeInput(d) {
    const dt = d instanceof Date ? d : new Date(d);
    if (Number.isNaN(dt.getTime())) return '';
    return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
}

function formatLocalDateTimeInput(d) {
    const dt = d instanceof Date ? d : new Date(d);
    if (Number.isNaN(dt.getTime())) return '';
    return `${formatLocalDateInput(dt)}T${formatLocalTimeInput(dt)}`;
}

function parseLocalDateTimeToIso(val) {
    const clean = String(val || '').trim();
    if (!clean) return null;
    const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
    if (match) {
        const dt = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), 0, 0);
        return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
    }
    const fallback = new Date(clean);
    return Number.isNaN(fallback.getTime()) ? null : fallback.toISOString();
}

function getFollowupInfo(lead) {
    if (!lead || !lead.followup_at || lead.followup_done === true) return null;
    const stage = getLeadCrmStage(lead);
    if (['CONVERTED', 'NOT_INTERESTED', 'SPAM'].includes(stage)) return null;
    const dt = new Date(lead.followup_at);
    if (Number.isNaN(dt.getTime())) return null;

    const now = new Date();
    const todayKey = formatLocalDateInput(now);
    const dtKey = formatLocalDateInput(dt);
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterdayKey = formatLocalDateInput(yesterday);
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const tomorrowKey = formatLocalDateInput(tomorrow);

    const timeStr = dt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    const shortDate = dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const isToday = dtKey === todayKey;
    const isYesterday = dtKey === yesterdayKey;
    const isTomorrow = dtKey === tomorrowKey;
    const isPastDay = dtKey < todayKey;
    const isOverdue = dt.getTime() < now.getTime();

    let pillText = '';
    let shortLabel = '';
    let compactLabel = '';
    if (isYesterday) {
        pillText = `Yesterday's Follow-Up · ${timeStr}`;
        shortLabel = `Yesterday ${timeStr}`;
        compactLabel = `Yesterday`;
    } else if (isPastDay) {
        pillText = `Follow-Up of ${shortDate} · ${timeStr}`;
        shortLabel = `Missed ${shortDate} ${timeStr}`;
        compactLabel = `Missed ${shortDate}`;
    } else if (isToday) {
        pillText = isOverdue ? `Today (Overdue) · ${timeStr}` : `Call at ${timeStr}`;
        shortLabel = `Today ${timeStr}`;
        compactLabel = timeStr;
    } else if (isTomorrow) {
        pillText = `Tomorrow · ${timeStr}`;
        shortLabel = `Tomorrow ${timeStr}`;
        compactLabel = `Tmrw ${timeStr}`;
    } else {
        pillText = `${shortDate} · ${timeStr}`;
        shortLabel = `${shortDate}, ${timeStr}`;
        compactLabel = shortDate;
    }

    return {
        dateObj: dt,
        isToday,
        isYesterday,
        isPastDay,
        isDueTodayOrOverdue: isToday || isPastDay,
        isOverdue,
        pillText,
        shortLabel,
        compactLabel,
        fullLabel: `${dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} at ${timeStr}`
    };
}

function toggleUpcomingFollowups() {
    crmShowUpcomingFollowups = !crmShowUpcomingFollowups;
    renderTodaysFollowups(Array.isArray(allLeadsCache) ? allLeadsCache : []);
}

function renderTodaysFollowups(leads) {
    const box = document.getElementById('crm-followups-box');
    const cardsEl = document.getElementById('crm-followups-cards');
    const countEl = document.getElementById('crm-followups-count');
    const subEl = document.getElementById('crm-followups-subtitle');
    const toggleBtn = document.getElementById('crm-followups-toggle-btn');
    if (!box || !cardsEl) return;

    const dueItems = [];

    (leads || []).forEach((lead) => {
        const info = getFollowupInfo(lead);
        if (!info) return;
        // Show ONLY follow-ups due TODAY or missed from YESTERDAY / earlier past dates
        // Future dates stay cleanly on the lead row badge until that date arrives
        if (info.isDueTodayOrOverdue) {
            dueItems.push({ lead, info });
        }
    });

    dueItems.sort((a, b) => a.info.dateObj - b.info.dateObj);

    if (dueItems.length === 0) {
        box.style.display = 'none';
        return;
    }

    box.style.display = 'flex';
    const showingList = dueItems;
    const missedCount = dueItems.filter(x => x.info.isPastDay).length;
    const todayCount = dueItems.filter(x => x.info.isToday).length;

    if (countEl) countEl.innerText = dueItems.length;
    if (subEl) {
        if (missedCount > 0 && todayCount > 0) {
            subEl.innerText = `${todayCount} for today · ${missedCount} missed from earlier date`;
        } else if (missedCount > 0) {
            subEl.innerText = `${missedCount} missed follow-up${missedCount === 1 ? '' : 's'} (call or mark Done)`;
        } else {
            subEl.innerText = 'Across all segments';
        }
    }
    if (toggleBtn) {
        toggleBtn.style.display = 'none';
    }

    const brandLabel = escapeHtmlSafe(typeof appBrandName === 'string' && appBrandName ? appBrandName : 'Street Talks');
    cardsEl.innerHTML = showingList.map(({ lead, info }) => {
        const safeId = escapeHtmlSafe(lead.id);
        const safeName = escapeHtmlSafe(lead.customer_name || 'Unknown');
        const displayPhone = formatDisplayPhone(lead.phone_number);
        const dialTel = formatDialablePhone(lead.phone_number);
        const cat = getLeadSourceCategory(lead);
        const srcBadge = cat === 'AD' ? 'Ad Lead' : (cat === 'MANUAL' ? 'Manual' : 'WhatsApp');
        const notePreview = lead.crm_notes || lead.service_required || lead.business_type || 'N/A';

        return `
            <div class="crm-followup-card" onclick="openCrmDetailModal('${safeId}')">
                <div class="crm-followup-card-top">
                    <span class="crm-followup-src-tag">${srcBadge}</span>
                    <span class="crm-followup-brand">${brandLabel}</span>
                </div>
                <div class="crm-followup-name">${safeName}</div>
                <div class="crm-followup-phone">${escapeHtmlSafe(displayPhone)}</div>
                <div class="crm-followup-time-pill ${info.isOverdue ? 'is-overdue' : ''}">⏰ ${escapeHtmlSafe(info.pillText)}</div>
                <div class="crm-followup-note" title="${escapeHtmlSafe(notePreview)}">Note: ${escapeHtmlSafe(notePreview)}</div>
                <div class="crm-followup-card-actions">
                    ${dialTel ? `<a href="tel:${escapeHtmlSafe(dialTel)}" onclick="trackOutgoingCall('${safeId}', event)" class="crm-mini-btn call-btn" style="padding: 4px 10px; font-size: 0.74rem; flex: 1;">📞 Call</a>` : ''}
                    <button type="button" class="crm-mini-btn" style="padding: 4px 10px; font-size: 0.74rem;" onclick="markLeadFollowupDone('${safeId}', event)">✓ Done</button>
                </div>
            </div>
        `;
    }).join('');
}

async function markLeadFollowupDone(leadId, event) {
    if (event) event.stopPropagation();
    const lead = allLeadsCache.find((l) => l.id === leadId);
    if (!lead) return;
    lead.followup_done = true;
    renderCrmPanel(true);
    if (activeDetailLeadId === leadId) openCrmDetailModal(leadId);
    try {
        const res = await fetch(`/api/admin/leads/${leadId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ followup_done: true })
        });
        const data = await res.json();
        if (res.ok && data.success && data.lead) {
            Object.assign(lead, data.lead);
            renderCrmPanel(true);
            if (activeDetailLeadId === leadId) openCrmDetailModal(leadId);
        }
    } catch (err) {
        console.error('Mark follow-up done error:', err);
    }
}

// ============================================
// CRM Lead Detail Sheet Modal (Tap any row)
// ============================================
let activeDetailLeadId = null;

function openCrmDetailModal(leadId) {
    const lead = allLeadsCache.find((l) => l.id === leadId);
    if (!lead) return;
    activeDetailLeadId = lead.id;

    const modal = document.getElementById('crm-detail-modal');
    if (!modal) return;

    const score = getLeadScore(lead);
    const meta = getScoreMeta(score);
    const spam = isLeadSpam(lead);
    const stageKey = getLeadCrmStage(lead);
    const stageMeta = CRM_STAGE_MAP[stageKey] || CRM_STAGES[0];
    const displayPhone = formatDisplayPhone(lead.phone_number);
    const dialTel = formatDialablePhone(lead.phone_number);
    const added = formatCrmAddedDate(lead.created_at || lead.updated_at);

    document.getElementById('crm-dt-name').innerText = lead.customer_name || 'Unknown';
    const prioEl = document.getElementById('crm-dt-prio');
    if (prioEl) {
        prioEl.className = `crm-priority-ribbon ${spam ? 'prio-spam' : (meta.tier === 'HIGH' ? 'prio-high' : (meta.tier === 'MEDIUM' ? 'prio-medium' : 'prio-low'))}`;
        prioEl.innerText = spam ? 'SPAM' : meta.tier;
        prioEl.style.marginTop = '0';
    }
    const scoreEl = document.getElementById('crm-dt-score');
    if (scoreEl) scoreEl.innerText = spam ? '' : `${score}/100`;
    document.getElementById('crm-dt-phone').innerText = displayPhone;

    const cat = getLeadSourceCategory(lead);
    const srcText = cat === 'AD' ? 'Meta Ad' : (cat === 'MANUAL' ? (lead.source || 'Manual') : 'WhatsApp');
    const srcEl = document.getElementById('crm-dt-source');
    if (srcEl) {
        srcEl.innerHTML = `<span style="font-size: 0.68rem; background: rgba(37,99,235,0.12); color: #2563eb; padding: 1px 6px; border-radius: 4px; font-weight: 700;">${escapeHtmlSafe(srcText)}</span>`;
    }
    const addedEl = document.getElementById('crm-dt-added');
    if (addedEl) addedEl.innerText = added.date !== '-' ? `Added ${added.date}` : '';

    // Inline stage dropdown
    const stageSel = document.getElementById('crm-dt-stage-select');
    if (stageSel) {
        stageSel.innerHTML = CRM_STAGES.map((st) =>
            `<option value="${st.key}" ${st.key === stageKey ? 'selected' : ''}>${escapeHtmlSafe(st.label)}</option>`
        ).join('');
        stageSel.className = `crm-stage-select ${stageMeta.cssClass}`;
    }

    // Active Follow-Up Banner
    const fuBanner = document.getElementById('crm-dt-followup-banner');
    const fuText = document.getElementById('crm-dt-followup-text');
    const fuInfo = getFollowupInfo(lead);
    if (fuBanner && fuText) {
        if (fuInfo) {
            fuBanner.style.display = 'flex';
            fuBanner.classList.toggle('is-overdue', fuInfo.isOverdue);
            fuText.innerText = `${fuInfo.isOverdue ? '⚠️ Overdue · ' : '⏰ '}${fuInfo.fullLabel}`;
        } else {
            fuBanner.style.display = 'none';
        }
    }

    document.getElementById('crm-dt-business').innerText = lead.business_type || 'Not added';
    document.getElementById('crm-dt-location').innerText = lead.location || 'Not added';
    document.getElementById('crm-dt-service').innerText = lead.service_required || 'General Enquiry';
    const budgetTimeline = [lead.budget, lead.timeline].filter(Boolean).join(' · ');
    document.getElementById('crm-dt-budget').innerText = budgetTimeline || 'Not added';
    document.getElementById('crm-dt-message').innerText = lead.last_message ? `"${lead.last_message}"` : 'No messages yet.';
    document.getElementById('crm-dt-notes').innerText = lead.crm_notes || 'No call notes yet. Tap "Follow-Up / Call Note" to log what the customer said.';

    const chatBtn = document.getElementById('crm-dt-chat-btn');
    if (chatBtn) {
        chatBtn.onclick = () => {
            closeCrmDetailModal();
            openChatFromCrm(lead.id);
        };
    }
    const callBtn = document.getElementById('crm-dt-call-btn');
    if (callBtn) {
        callBtn.href = dialTel ? `tel:${dialTel}` : '#';
        callBtn.style.display = dialTel ? 'inline-flex' : 'none';
        callBtn.onclick = (e) => {
            trackOutgoingCall(lead.id, e);
        };
    }
    const editBtn = document.getElementById('crm-dt-edit-btn');
    if (editBtn) {
        editBtn.onclick = () => {
            closeCrmDetailModal();
            openCrmEditModal(lead.id);
        };
    }

    modal.style.display = 'flex';
}

function closeCrmDetailModal() {
    activeDetailLeadId = null;
    const modal = document.getElementById('crm-detail-modal');
    if (modal) modal.style.display = 'none';
}

function onDetailStageChange(nextStage, selectEl) {
    if (!activeDetailLeadId) return;
    updateCrmStage(activeDetailLeadId, nextStage, selectEl);
}

function openPostCallFromDetail() {
    if (!activeDetailLeadId) return;
    const id = activeDetailLeadId;
    closeCrmDetailModal();
    openPostCallModal(id);
}

function markDetailFollowupDone() {
    if (!activeDetailLeadId) return;
    markLeadFollowupDone(activeDetailLeadId);
}

// ============================================
// Post-Call Auto Return Tracker & Modal (CRM-Only Notes & Follow-Up)
// ============================================
const POST_CALL_STORAGE_KEY = 'streettalks_pending_post_call';
let pcSelectedOutcome = 'ANSWERED';
let pcSelectedStage = 'INTERESTED';

function readPendingPostCall() {
    try {
        const raw = sessionStorage.getItem(POST_CALL_STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

function writePendingPostCall(obj) {
    try {
        if (!obj) sessionStorage.removeItem(POST_CALL_STORAGE_KEY);
        else sessionStorage.setItem(POST_CALL_STORAGE_KEY, JSON.stringify(obj));
    } catch (e) {}
}

function trackOutgoingCall(leadId, event) {
    if (event) event.stopPropagation();
    if (!leadId) return;
    writePendingPostCall({
        leadId,
        ts: Date.now(),
        leftPage: false
    });
}

function markPendingCallLeftPage() {
    const pending = readPendingPostCall();
    if (pending && !pending.leftPage && (Date.now() - pending.ts) < 2 * 60 * 60 * 1000) {
        pending.leftPage = true;
        writePendingPostCall(pending);
    }
}

function checkPendingPostCall(fromDataLoad = false) {
    const pending = readPendingPostCall();
    if (!pending || !pending.leadId) return;
    const elapsed = Date.now() - Number(pending.ts || 0);
    // Expire stale pending calls older than 2 hours
    if (elapsed > 2 * 60 * 60 * 1000) {
        writePendingPostCall(null);
        return;
    }
    // Wait until user actually left the page (dialer opened) OR tab reloaded after > 2.5s
    if (!pending.leftPage && !(fromDataLoad && elapsed > 2500)) {
        return;
    }
    // Ensure leads cache is loaded and PIN screen is unlocked before showing modal
    const pinOverlay = document.getElementById('pin-lock-overlay');
    if (pinOverlay && pinOverlay.style.display !== 'none') return;
    const lead = allLeadsCache.find((l) => l.id === pending.leadId);
    if (!lead) return;

    writePendingPostCall(null);
    setTimeout(() => {
        openPostCallModal(lead.id);
    }, 220);
}

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
        markPendingCallLeftPage();
    } else if (document.visibilityState === 'visible') {
        checkPendingPostCall(false);
    }
});

window.addEventListener('blur', () => {
    markPendingCallLeftPage();
});

window.addEventListener('focus', () => {
    checkPendingPostCall(false);
});

window.addEventListener('pageshow', () => {
    checkPendingPostCall(false);
});

function showPostCallError(msg) {
    const errEl = document.getElementById('pc-error');
    if (!errEl) return;
    if (msg) {
        errEl.innerText = msg;
        errEl.style.display = 'block';
    } else {
        errEl.innerText = '';
        errEl.style.display = 'none';
    }
}

function openPostCallModal(leadId, options = {}) {
    const lead = allLeadsCache.find((l) => l.id === leadId);
    if (!lead) return;

    document.getElementById('pc-lead-id').value = lead.id;
    const subEl = document.getElementById('pc-lead-subtitle');
    if (subEl) {
        subEl.innerText = `${lead.customer_name || 'Unknown'} · ${formatDisplayPhone(lead.phone_number)}`;
    }

    const existingStage = getLeadCrmStage(lead);
    const defaultStage = options.defaultStage
        || (['INTERESTED', 'FOLLOW_UP', 'CONTACTED', 'QUOTATION_SENT', 'AWAITING_DECISION', 'TOKEN_RECEIVED', 'CONVERTED', 'NOT_INTERESTED'].includes(existingStage)
            ? existingStage
            : 'INTERESTED');

    const defaultOutcome = options.defaultOutcome || (existingStage === 'CALLED_NO_RESPONSE' && !options.defaultStage ? 'NOT_TAKEN' : 'ANSWERED');
    pcSelectedStage = defaultStage;
    selectPostCallOutcome(defaultOutcome);
    selectPostCallStage(defaultStage);

    // Pre-fill existing active follow-up date & time if present (single unified datetime-local input)
    const fuDtEl = document.getElementById('pc-followup-datetime');
    if (fuDtEl) {
        fuDtEl.value = (lead.followup_at && !lead.followup_done)
            ? formatLocalDateTimeInput(lead.followup_at)
            : '';
    }

    const notesEl = document.getElementById('pc-notes');
    if (notesEl) notesEl.value = lead.crm_notes || '';

    showPostCallError('');
    const modal = document.getElementById('post-call-modal');
    if (modal) modal.style.display = 'flex';
}

function closePostCallModal() {
    const modal = document.getElementById('post-call-modal');
    if (modal) modal.style.display = 'none';
    document.body.classList.remove('modal-keyboard-open');
    showPostCallError('');
}

function selectPostCallOutcome(outcome) {
    pcSelectedOutcome = outcome === 'NOT_TAKEN' ? 'NOT_TAKEN' : 'ANSWERED';
    const notTakenBtn = document.getElementById('pc-outcome-not-taken');
    const answeredBtn = document.getElementById('pc-outcome-answered');
    const stageSec = document.getElementById('pc-stage-section');

    if (notTakenBtn) {
        notTakenBtn.classList.add('is-not-taken');
        notTakenBtn.classList.toggle('active', pcSelectedOutcome === 'NOT_TAKEN');
    }
    if (answeredBtn) {
        answeredBtn.classList.toggle('active', pcSelectedOutcome === 'ANSWERED');
    }
    if (stageSec) {
        stageSec.style.display = pcSelectedOutcome === 'ANSWERED' ? 'flex' : 'none';
    }
    updatePostCallFollowupVisibility();
}

function selectPostCallStage(stageKey) {
    pcSelectedStage = stageKey || 'INTERESTED';
    document.querySelectorAll('#pc-stage-chips .pc-stage-chip').forEach((btn) => {
        btn.classList.toggle('active', btn.getAttribute('data-stage') === pcSelectedStage);
    });
    updatePostCallFollowupVisibility();
}

function updatePostCallFollowupVisibility() {
    const fuSec = document.getElementById('pc-followup-section');
    const reqTag = document.getElementById('pc-followup-req-tag');
    if (!fuSec) return;

    const isClosed = pcSelectedOutcome === 'ANSWERED' && ['CONVERTED', 'NOT_INTERESTED'].includes(pcSelectedStage);
    fuSec.style.display = isClosed ? 'none' : 'flex';
    if (reqTag) {
        reqTag.innerText = (pcSelectedOutcome === 'ANSWERED' && pcSelectedStage === 'FOLLOW_UP')
            ? '(Required)'
            : '(Optional)';
    }
}

function applyPostCallPreset(preset) {
    const now = new Date();
    let target = new Date(now);
    if (preset === '2H') {
        target = new Date(now.getTime() + 2 * 60 * 60 * 1000);
    } else if (preset === 'TODAY_5PM') {
        target.setHours(17, 0, 0, 0);
        if (target.getTime() <= now.getTime() + 15 * 60 * 1000) {
            target.setDate(target.getDate() + 1);
            target.setHours(10, 0, 0, 0);
        }
    } else if (preset === 'TOMORROW_10AM') {
        target.setDate(target.getDate() + 1);
        target.setHours(10, 0, 0, 0);
    } else if (preset === '3D') {
        target.setDate(target.getDate() + 3);
        target.setHours(10, 0, 0, 0);
    } else if (preset === '7D') {
        target.setDate(target.getDate() + 7);
        target.setHours(10, 0, 0, 0);
    }
    const fuDtEl = document.getElementById('pc-followup-datetime');
    if (fuDtEl) fuDtEl.value = formatLocalDateTimeInput(target);
}

function clearPostCallFollowup() {
    const fuDtEl = document.getElementById('pc-followup-datetime');
    if (fuDtEl) fuDtEl.value = '';
}

async function savePostCallUpdate() {
    const leadId = document.getElementById('pc-lead-id')?.value?.trim();
    if (!leadId) return;
    showPostCallError('');

    const finalStage = pcSelectedOutcome === 'NOT_TAKEN' ? 'CALLED_NO_RESPONSE' : pcSelectedStage;
    const finalCallStatus = pcSelectedOutcome === 'NOT_TAKEN' ? 'NOT_TAKEN' : 'CALLED';
    const isClosed = ['CONVERTED', 'NOT_INTERESTED'].includes(finalStage);

    const fuDtVal = document.getElementById('pc-followup-datetime')?.value || '';
    if (finalStage === 'FOLLOW_UP' && !fuDtVal) {
        showPostCallError('Please select a Follow-Up Date & Time (or tap a quick preset above).');
        return;
    }

    const followupIso = (!isClosed && fuDtVal) ? parseLocalDateTimeToIso(fuDtVal) : null;
    const notes = (document.getElementById('pc-notes')?.value || '').trim();

    const saveBtn = document.getElementById('pc-save-btn');
    if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.innerText = 'Saving...';
    }

    try {
        const payload = {
            crm_stage: finalStage,
            call_status: finalCallStatus,
            last_call_outcome: pcSelectedOutcome,
            notes
        };
        if (isClosed) {
            payload.followup_done = true;
        } else if (followupIso) {
            payload.followup_at = followupIso;
            payload.followup_done = false;
        } else {
            payload.followup_at = null;
            payload.followup_done = false;
        }

        const res = await fetch(`/api/admin/leads/${leadId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'Could not save call update');

        const idx = allLeadsCache.findIndex((l) => l.id === leadId);
        if (idx !== -1 && data.lead) {
            allLeadsCache[idx] = { ...allLeadsCache[idx], ...data.lead };
        }

        // Keep WhatsApp Chat view clean: update ONLY its simple Called / Not Taken + Deal Won header badge
        if (currentLeadId === leadId && data.lead) {
            const callStatus = data.lead.call_status || (data.lead.called ? 'CALLED' : 'NOT_CALLED');
            const detailBadges = document.getElementById('detail-badges');
            if (detailBadges) {
                detailBadges.innerHTML = formatDetailHeaderBadges(data.lead);
            }
            if (typeof updateMenuCalledState === 'function') {
                updateMenuCalledState(callStatus === 'CALLED');
            }
        }

        closePostCallModal();
        renderLeads();
        renderCrmPanel(true);
    } catch (err) {
        console.error('Post-call update error:', err);
        showPostCallError(err.message || 'Failed to save update.');
    } finally {
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.innerText = '💾 Save to CRM';
        }
    }
}

function clearEditFollowupFields() {
    const dtEl = document.getElementById('crm-edit-followup-datetime');
    if (dtEl) dtEl.value = '';
}

function openChatFromCrm(leadId) {
    const lead = allLeadsCache.find((l) => l.id === leadId);
    if (lead) {
        loadLeadDetail(lead);
    }
}

async function updateCrmStage(leadId, nextStage, selectEl) {
    if (selectEl) {
        const nextMeta = CRM_STAGE_MAP[nextStage] || CRM_STAGES[0];
        selectEl.className = `crm-stage-select ${nextMeta.cssClass}`;
        selectEl.blur();
    }
    const lead = allLeadsCache.find((l) => l.id === leadId);
    const prevStage = lead ? getLeadCrmStage(lead) : null;
    if (lead) lead.crm_stage = nextStage;

    try {
        const res = await fetch(`/api/admin/leads/${leadId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ crm_stage: nextStage })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'Failed to update stage');

        if (lead && data.lead) {
            Object.assign(lead, data.lead);
        }
        renderLeads();
        renderCrmPanel(true);
        if (activeDetailLeadId === leadId) openCrmDetailModal(leadId);

        // If user switched stage to Follow-Up Needed without a scheduled date yet, prompt date/time immediately
        if (nextStage === 'FOLLOW_UP' && lead && (!lead.followup_at || lead.followup_done)) {
            if (activeDetailLeadId === leadId) closeCrmDetailModal();
            openPostCallModal(leadId, { defaultOutcome: 'ANSWERED', defaultStage: 'FOLLOW_UP' });
        }
    } catch (err) {
        console.error('CRM stage update error:', err);
        if (lead && prevStage) lead.crm_stage = prevStage;
        renderCrmPanel(true);
        alert('Failed to update pipeline stage.');
    }
}

async function updateCrmCallStatus(leadId, nextStatus) {
    const lead = allLeadsCache.find((l) => l.id === leadId);
    try {
        const res = await fetch(`/api/admin/leads/${leadId}/called`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ call_status: nextStatus })
        });
        const data = await res.json();
        if (data.success && lead) {
            lead.called = data.called;
            lead.call_status = data.call_status;
            if (data.crm_stage) lead.crm_stage = data.crm_stage;
            lead.called_at = data.called ? new Date().toISOString() : null;
            renderLeads();
            renderCrmPanel(true);
        }
    } catch (err) {
        console.error('CRM call status update error:', err);
        alert('Failed to update call status.');
    }
}

function showCrmModalError(msg) {
    const errEl = document.getElementById('crm-edit-error');
    if (!errEl) return;
    if (msg) {
        errEl.innerText = msg;
        errEl.style.display = 'block';
    } else {
        errEl.innerText = '';
        errEl.style.display = 'none';
    }
}

function openCrmAddModal() {
    document.getElementById('crm-edit-id').value = '';
    const titleEl = document.getElementById('crm-modal-title');
    if (titleEl) titleEl.innerText = '➕ Add New CRM Lead';
    const saveBtn = document.getElementById('crm-edit-save-btn');
    if (saveBtn) saveBtn.innerText = '➕ Add Lead';

    const phoneEl = document.getElementById('crm-edit-phone');
    if (phoneEl) {
        phoneEl.value = '';
        phoneEl.disabled = false;
        phoneEl.style.color = 'var(--text-primary)';
    }
    document.getElementById('crm-edit-name').value = '';
    document.getElementById('crm-edit-email').value = '';
    document.getElementById('crm-edit-location').value = '';
    document.getElementById('crm-edit-business').value = '';
    document.getElementById('crm-edit-service').value = '';
    document.getElementById('crm-edit-budget').value = '';
    document.getElementById('crm-edit-timeline').value = '';
    document.getElementById('crm-edit-source').value = 'MANUAL';
    const stageSel = document.getElementById('crm-edit-stage');
    if (stageSel) stageSel.value = 'NEW_LEAD';
    clearEditFollowupFields();
    const callHidden = document.getElementById('crm-edit-call-status');
    if (callHidden) callHidden.value = 'NOT_CALLED';
    document.getElementById('crm-edit-notes').value = '';
    syncCrmEditScore(50);
    showCrmModalError('');
    document.getElementById('crm-edit-modal').style.display = 'flex';
    setTimeout(() => {
        const nameInput = document.getElementById('crm-edit-name');
        if (nameInput) nameInput.focus();
    }, 50);
}

function openCrmEditModal(leadId) {
    const lead = allLeadsCache.find((l) => l.id === leadId);
    if (!lead) return;
    const score = getLeadScore(lead);
    const titleEl = document.getElementById('crm-modal-title');
    if (titleEl) titleEl.innerText = '✏️ Edit CRM Lead';
    const saveBtn = document.getElementById('crm-edit-save-btn');
    if (saveBtn) saveBtn.innerText = '💾 Save Changes';

    document.getElementById('crm-edit-id').value = lead.id;
    const phoneEl = document.getElementById('crm-edit-phone');
    if (phoneEl) {
        phoneEl.value = formatDisplayPhone(lead.phone_number);
        phoneEl.disabled = true;
        phoneEl.style.color = 'var(--text-secondary)';
    }
    document.getElementById('crm-edit-name').value = lead.customer_name || '';
    document.getElementById('crm-edit-email').value = lead.email || '';
    document.getElementById('crm-edit-location').value = lead.location || '';
    document.getElementById('crm-edit-business').value = lead.business_type || '';
    document.getElementById('crm-edit-service').value = lead.service_required || '';
    document.getElementById('crm-edit-budget').value = lead.budget || '';
    document.getElementById('crm-edit-timeline').value = lead.timeline || '';
    const srcSel = document.getElementById('crm-edit-source');
    if (srcSel) {
        const srcVal = String(lead.source || 'MANUAL').toUpperCase();
        const mapped = srcVal === 'ORGANIC_WHATSAPP' ? 'WHATSAPP' : (srcVal.includes('META') ? 'META_AD' : srcVal);
        srcSel.value = Array.from(srcSel.options).some((o) => o.value === mapped) ? mapped : 'MANUAL';
    }
    const stageSel = document.getElementById('crm-edit-stage');
    if (stageSel) {
        stageSel.value = getLeadCrmStage(lead);
    }
    const editFuDt = document.getElementById('crm-edit-followup-datetime');
    if (editFuDt) {
        editFuDt.value = (lead.followup_at && !lead.followup_done)
            ? formatLocalDateTimeInput(lead.followup_at)
            : '';
    }
    const callHidden = document.getElementById('crm-edit-call-status');
    if (callHidden) {
        callHidden.value = lead.call_status || (lead.called === true ? 'CALLED' : 'NOT_CALLED');
    }
    document.getElementById('crm-edit-notes').value = lead.crm_notes || lead.requirements || '';
    syncCrmEditScore(score);
    showCrmModalError('');
    document.getElementById('crm-edit-modal').style.display = 'flex';
}

function closeCrmEditModal() {
    const modal = document.getElementById('crm-edit-modal');
    if (modal) modal.style.display = 'none';
    document.body.classList.remove('modal-keyboard-open');
    showCrmModalError('');
}

function syncCrmEditScore(rawVal, source = 'init') {
    const rawStr = String(rawVal ?? '').trim();
    const rangeEl = document.getElementById('crm-edit-score-range');
    const numEl = document.getElementById('crm-edit-score');
    const previewEl = document.getElementById('crm-edit-tier-preview');

    if (source === 'input' && rawStr === '') {
        if (rangeEl) rangeEl.value = 0;
        if (previewEl) {
            const meta = getScoreMeta(0);
            previewEl.className = `status-badge ${meta.badgeClass}`;
            previewEl.innerText = `${meta.score} · ${meta.label}`;
        }
        return;
    }

    const clamped = Math.max(0, Math.min(100, Math.round(Number(rawStr) || 0)));
    if (rangeEl && source !== 'slider') rangeEl.value = clamped;
    if (numEl && source !== 'input') numEl.value = clamped;
    if (previewEl) {
        const meta = getScoreMeta(clamped);
        previewEl.className = `status-badge ${meta.badgeClass}`;
        previewEl.innerText = `${meta.isHigh ? '⭐ ' : ''}${meta.score} · ${meta.label}`;
    }
}

async function saveCrmLeadEdit() {
    const id = document.getElementById('crm-edit-id').value.trim();
    const isAddMode = !id;
    const customerName = document.getElementById('crm-edit-name').value.trim();
    const phoneNumber = document.getElementById('crm-edit-phone').value.trim();

    showCrmModalError('');
    if (!customerName) {
        showCrmModalError('Please enter the customer name.');
        return;
    }
    if (isAddMode && phoneNumber.replace(/\D/g, '').length < 7) {
        showCrmModalError('Please enter a valid phone number.');
        return;
    }

    const saveBtn = document.getElementById('crm-edit-save-btn');
    if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.innerText = isAddMode ? 'Adding...' : 'Saving...';
    }
    try {
        const selectedStage = document.getElementById('crm-edit-stage')?.value || 'NEW_LEAD';
        const editFuDtVal = document.getElementById('crm-edit-followup-datetime')?.value || '';
        const editFollowupIso = editFuDtVal ? parseLocalDateTimeToIso(editFuDtVal) : null;
        const payload = {
            customer_name: customerName,
            lead_score: Number(document.getElementById('crm-edit-score').value),
            email: document.getElementById('crm-edit-email').value.trim(),
            location: document.getElementById('crm-edit-location').value.trim(),
            business_type: document.getElementById('crm-edit-business').value.trim(),
            service_required: document.getElementById('crm-edit-service').value.trim(),
            budget: document.getElementById('crm-edit-budget').value.trim(),
            timeline: document.getElementById('crm-edit-timeline').value.trim(),
            source: document.getElementById('crm-edit-source').value,
            crm_stage: selectedStage,
            followup_at: editFollowupIso,
            notes: document.getElementById('crm-edit-notes').value.trim()
        };
        if (isAddMode) {
            payload.phone_number = phoneNumber;
        }

        const res = await fetch(isAddMode ? '/api/admin/leads' : `/api/admin/leads/${id}`, {
            method: isAddMode ? 'POST' : 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'Could not save lead');

        if (isAddMode && data.lead) {
            allLeadsCache.unshift(data.lead);
        } else if (data.lead) {
            const idx = allLeadsCache.findIndex((l) => l.id === id);
            if (idx !== -1) {
                allLeadsCache[idx] = { ...allLeadsCache[idx], ...data.lead };
            }
        }
        closeCrmEditModal();
        renderLeads();
        renderCrmPanel(true);
    } catch (err) {
        console.error('CRM save error:', err);
        showCrmModalError(err.message || 'Could not save lead.');
    } finally {
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.innerText = isAddMode ? '➕ Add Lead' : '💾 Save Changes';
        }
    }
}

window.uploadAiProfileSamplePhotos = uploadAiProfileSamplePhotos;
window.removeAiProfileSamplePhoto = removeAiProfileSamplePhoto;
window.enforceMinBudget = enforceMinBudget;
window.openCrmAddModal = openCrmAddModal;

window.toggleCrmPanel = toggleCrmPanel;
window.showCrmPanel = showCrmPanel;
window.hideCrmPanel = hideCrmPanel;
window.setCrmSourceTab = setCrmSourceTab;
window.setCrmFilter = setCrmFilter;
window.onCrmPriorityChange = onCrmPriorityChange;
window.onCrmMonthChange = onCrmMonthChange;
window.onCrmSearchInput = onCrmSearchInput;
window.clearCrmSearch = clearCrmSearch;
window.onCrmSortChange = onCrmSortChange;
window.openChatFromCrm = openChatFromCrm;
window.updateCrmStage = updateCrmStage;
window.updateCrmCallStatus = updateCrmCallStatus;
window.openCrmEditModal = openCrmEditModal;
window.closeCrmEditModal = closeCrmEditModal;
window.syncCrmEditScore = syncCrmEditScore;
window.saveCrmLeadEdit = saveCrmLeadEdit;
window.clearEditFollowupFields = clearEditFollowupFields;
window.formatDialablePhone = formatDialablePhone;
window.handleDrawerCallClick = handleDrawerCallClick;
window.toggleUpcomingFollowups = toggleUpcomingFollowups;
window.markLeadFollowupDone = markLeadFollowupDone;
window.openCrmDetailModal = openCrmDetailModal;
window.closeCrmDetailModal = closeCrmDetailModal;
window.onDetailStageChange = onDetailStageChange;
window.openPostCallFromDetail = openPostCallFromDetail;
window.markDetailFollowupDone = markDetailFollowupDone;
window.trackOutgoingCall = trackOutgoingCall;
window.openPostCallModal = openPostCallModal;
window.closePostCallModal = closePostCallModal;
window.selectPostCallOutcome = selectPostCallOutcome;
window.selectPostCallStage = selectPostCallStage;
window.applyPostCallPreset = applyPostCallPreset;
window.clearPostCallFollowup = clearPostCallFollowup;
window.savePostCallUpdate = savePostCallUpdate;
window.toggleVoiceRecording = toggleVoiceRecording;
window.stopAndPreviewRecording = stopAndPreviewRecording;
window.cancelVoiceRecording = cancelVoiceRecording;
window.confirmSendVoiceRecording = confirmSendVoiceRecording;
window.requestAppNotifications = requestAppNotifications;
window.closeAdPreviewModal = closeAdPreviewModal;
window.viewCampaignDetails = viewCampaignDetails;
window.openAdPreviewModal = viewCampaignDetails;
window.switchAdPlacementPreview = switchAdPlacementPreview;
window.switchAdPreviewTab = switchAdPreviewTab;
window.openWaDestPreviewModal = openWaDestPreviewModal;
window.closeWaDestPreviewModal = closeWaDestPreviewModal;
window.closeInsightsModal = closeInsightsModal;
window.viewCampaignInsights = viewCampaignInsights;
window.toggleAi = toggleAi;
window.toggleBulkPanel = toggleBulkPanel;
window.toggleDarkMode = toggleDarkMode;

let appBrandName = 'Street Talks';

async function loadDynamicBranding() {
    try {
        const res = await fetch('/api/branding');
        if (!res.ok) return;
        const data = await res.json();
        const name = (data.companyName || '').trim() || 'Street Talks';
        appBrandName = name;
        document.title = `${name} - WhatsApp CRM & Dashboard`;
        const navEl = document.getElementById('brand-name-nav');
        if (navEl) navEl.innerText = name;
        const emptyEl = document.getElementById('brand-name-empty');
        if (emptyEl) emptyEl.innerText = `${name} WhatsApp`;
        const pinEl = document.getElementById('brand-name-pin');
        if (pinEl) pinEl.innerText = name;
        const previewBrand = document.getElementById('preview-brand-name');
        if (previewBrand) previewBrand.innerText = name;
        const previewHeadline = document.getElementById('preview-headline');
        if (previewHeadline && !document.getElementById('camp-headline')?.value) {
            previewHeadline.innerText = `Chat with ${name}`;
        }
        const wpWelcome = document.getElementById('wp-preview-welcome');
        if (wpWelcome) wpWelcome.innerText = `Sure! Welcome to ${name}. ✓✓`;
    } catch (e) {}
}

// Initial load with authentication verification
loadDynamicBranding();
checkAuthOnStartup();

// Automatic Live Sync: Automatically poll every 3 seconds only if authenticated
setInterval(() => {
    if (adminToken && (!document.getElementById('pin-lock-overlay') || document.getElementById('pin-lock-overlay').style.display === 'none')) {
        fetchLeads(true); // silent polling
    }
}, 3000);

