/* sensei-only.js · makes Sensei Sam the only bot on the hub.
 * Loaded after the hub's main script (index.html does this). It:
 *  1) removes the Grade A bot's controls and switches the helper's bot OFF if it is running
 *  2) removes the hub's own Last Responder signals, chart markers and panel
 *  3) optionally removes the manual Buy ABOVE / BELOW buttons (set HIDE_MANUAL_BUY = true)
 * Sensei Sam has its own copy of the Last Responder logic, so it is not affected. */
(() => {
'use strict';
const HIDE_MANUAL_BUY = false;
const $ = id => document.getElementById(id);
const hide = e => { if (e) e.style.display = 'none'; };

// 1) Grade A bot
['botBtn', 'botRules', 'botStat'].forEach(id => hide($(id)));
hide($('botMax') && $('botMax').closest('.row'));
setInterval(async () => {          // if the helper's bot is on (from an earlier session), turn it off and keep it off
  try {
    if (!K.on || !BOTS || !BOTS.on) return;
    BOTS = await helper('/bot', { method: 'POST', body: JSON.stringify({ on: false }) });
    console.warn('[sensei-only] stopped the helper Grade A bot');
  } catch (e) {}
}, 3000);

// 2) the hub's Last Responder
window.lrTick = () => {};
window.renderLR = () => {};
LRV = null; lrOn = false; store.set('lrOn', false);
$('lrBtn').onclick = null; hide($('lrBtn'));
const lrSec = [...document.querySelectorAll('.sec')].find(s => /^last responder/i.test(s.textContent.trim()));
if (lrSec) { hide(lrSec); hide($('lrBox')); }

// 3) manual buying (off by default: you may want to keep it)
if (HIDE_MANUAL_BUY) {
  window.kBuy = async () => {};
  ['kAbove', 'kBelow'].forEach(id => hide($(id)));
  hide($('kStake') && $('kStake').closest('.row'));
}
})();
