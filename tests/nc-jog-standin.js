// A stand-in for ncSender's own jog buttons (nc-step-control and nc-jog-control, which ncSender registers for
// plugins) with the same parts and sizes as ncSender 2.0's JogControls.vue and StepControl.vue, for the layout
// tests. The jogging itself is ncSender's: here a press is only recorded in window.ncJogPresses.
(function () {
  if (window.customElements.get('nc-jog-control')) return;
  var css = document.createElement('style');
  // ncSender's scoped styles: a class plus a data-v attribute, !important exactly where ncSender has it.
  css.textContent = [
    '.step-control[data-v-nc]{display:flex;align-items:center;gap:var(--gap-xs,6px)}',
    '.step-seg[data-v-nc]{position:relative;display:inline-grid;grid-template-columns:repeat(3,minmax(52px,1fr));height:34px;padding:2px;border:1px solid var(--color-border);border-radius:var(--radius-small);background:var(--color-surface-muted)}',
    '.step-btn-wrapper[data-v-nc]{position:relative;display:flex}',
    '.step-seg__btn[data-v-nc]{flex:1 1 auto;min-width:0!important;width:100%!important;padding:0 10px!important;border:none!important;border-radius:4px!important;background:transparent!important;box-shadow:none!important;color:var(--color-text-secondary)!important;font:inherit;font-size:.85rem!important;font-weight:600;display:inline-flex;align-items:center;justify-content:center}',
    '.step-seg__btn[data-v-nc][aria-pressed="true"]{color:#fff!important;background:var(--color-accent)!important}',
    '.step-label[data-v-nc],.feed-rate-label[data-v-nc]{font-size:.78rem;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--color-text-primary)}',
    '.feed-rate-select[data-v-nc]{width:80px;height:34px;padding:0 8px;font-weight:600;border:1px solid var(--color-border);border-radius:var(--radius-small);background:var(--color-surface);color:var(--color-text-primary);font-size:.85rem;text-align:center}',
    '.jog-controls[data-v-nc]{display:flex;flex-direction:column;gap:12px;height:100%}',
    '.jog-controls.jog-controls-probe[data-v-nc]{height:unset;align-items:center}',
    '.jog-grid[data-v-nc]{display:flex;gap:4px;align-items:stretch;height:100%}',
    '.jog-controls-probe .jog-grid[data-v-nc]{height:unset}',
    '.jog-xy[data-v-nc]{display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);gap:4px;width:180px;height:100%}',
    '.jog-controls-probe .jog-xy[data-v-nc]{height:180px!important}',
    '.plugin-dialog .jog-xy[data-v-nc]{width:180px!important}',
    '.jog-z[data-v-nc]{display:flex;flex-direction:column;gap:4px;width:60px}',
    '.jog-btn[data-v-nc]{border-radius:var(--radius-small)!important;border:1px solid var(--color-border)!important;background:var(--color-surface-muted)!important;font-size:1rem;font-weight:600;color:var(--color-text-primary)!important;padding:unset!important}',
    '.jog-btn.pressed[data-v-nc]{background:var(--color-accent);color:#fff;box-shadow:0 0 10px rgba(26,188,156,.5)}',
    '.jog-z-btn[data-v-nc]{flex:1;font-weight:bold}',
    '.jog-center[data-v-nc]{width:100%;height:100%;border:1px solid #dc2626!important;background:transparent!important;color:#dc2626!important;padding:unset!important}'
  ].join('');
  document.head.appendChild(css);
  window.ncJogPresses = [];
  function press(b, name) {
    var t0 = 0;
    b.addEventListener('mousedown', function () { t0 = Date.now(); });
    b.addEventListener('mouseup', function () { window.ncJogPresses.push({ button: name, held: Date.now() - t0 >= 300 }); });
  }
  customElements.define('nc-step-control', class extends HTMLElement {
    connectedCallback() {
      if (this.firstChild) return;
      this.innerHTML = '<div class="nc-step-control-wrapper"><div class="step-control" data-v-nc><span class="step-label" data-v-nc>Step</span><div class="step-seg" data-v-nc>' +
        ['0.1', '1', '10'].map(function (v) { return '<div class="step-btn-wrapper" data-v-nc><button type="button" class="step-seg__btn" data-v-nc aria-pressed="' + (v === '1') + '">' + v + '</button></div>'; }).join('') +
        '</div><span class="feed-rate-label" data-v-nc>Feed</span><select class="feed-rate-select" data-v-nc><option>3000</option></select></div></div>';
    }
  });
  customElements.define('nc-jog-control', class extends HTMLElement {
    connectedCallback() {
      if (this.firstChild) return;
      var names = ['X-Y+', 'Y+', 'X+Y+', 'X-', '', 'X+', 'X-Y-', 'Y-', 'X+Y-'];
      this.innerHTML = '<div class="nc-jog-control-wrapper"><div class="jog-controls jog-controls-probe" data-v-nc><div class="jog-grid" data-v-nc><div class="jog-xy" data-v-nc>' +
        names.map(function (n) { return n ? '<button class="jog-btn" data-v-nc data-nc="' + n + '">' + n + '</button>' : '<button class="jog-center" data-v-nc title="Stop / Soft Reset">&#9632;</button>'; }).join('') +
        '</div><div class="jog-z" data-v-nc><button class="jog-btn jog-z-btn" data-v-nc data-nc="Z+">Z+</button><button class="jog-btn jog-z-btn" data-v-nc data-nc="Z-">Z-</button></div></div></div></div>';
      Array.prototype.forEach.call(this.querySelectorAll('[data-nc]'), function (b) { press(b, b.getAttribute('data-nc')); });
    }
  });
})();
