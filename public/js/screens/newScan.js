import { el, fmt, debounce, createDisposer } from '../util.js';
import { api } from '../api.js';
import { emptyState } from '../components/ui.js';
import { notify, notifyError } from '../components/toast.js';
import { resolveBots, estimateMs, modeDetail } from '../botSelection.js';
import { createCrawlOptions } from './crawlOptions.js';

// Bot counts and timings are derived from the live selection, never hardcoded —
// see public/js/botSelection.js.
const MODES = [
  { id: 'quick', label: 'Quick' },
  { id: 'standard', label: 'Standard' },
  { id: 'deep', label: 'Deep' },
];

const TABS = [
  { id: 'crawl', label: 'Crawl a site' },
  { id: 'paste', label: 'Paste URLs' },
  { id: 'upload', label: 'Upload CSV / TXT' },
  { id: 'sitemap', label: 'Sitemap discovery' },
];

/** S2 — New scan. */
export async function newScanScreen({ navigate }) {
  const disposer = createDisposer();
  const state = {
    tab: 'crawl',
    mode: 'standard',
    urlCount: 0,
    validation: null,
    botKeys: null,
    ownershipAck: false,
    busy: false,
  };

  let bots = [];
  let crawlDefaults = null;
  try {
    bots = (await api.bots({ enabled: 'true' })).items;
  } catch (err) {
    notifyError(err, 'Could not load the bot registry');
  }
  try {
    crawlDefaults = (await api.settings()).config.crawl;
  } catch (err) {
    notifyError(err, 'Could not load the crawl settings');
  }
  const crawlOptions = crawlDefaults ? createCrawlOptions({ defaults: crawlDefaults }) : null;
  const crawling = () => state.tab === 'crawl';
  /**
   * Null until the user touches the picker, so each mode's own default applies —
   * quick means the core bots, standard and deep mean everything. Pre-filling
   * the set with all 38 made every mode look like an explicit choice of 38, and
   * quick mode silently stopped defaulting to six.
   */
  const effectiveBots = () => new Set(resolveBots(bots, state.mode, state.botKeys));

  /** The first toggle turns the mode's default into an explicit selection. */
  function editBots(change) {
    if (!state.botKeys) state.botKeys = effectiveBots();
    change(state.botKeys);
    renderBotSelector();
    renderModes();
  }

  const root = el('div', { class: 'screen screen--narrow stack' });
  const nameInput = el('input', { class: 'input', type: 'text', placeholder: 'Auto-filled from the first URL', id: 'scan-name' });
  const textarea = el('textarea', { class: 'input mono', placeholder: 'https://example.com/\nhttps://example.com/pricing', id: 'scan-urls' });
  const validitySummary = el('div', { class: 'validity dim mono' });
  const tabBody = el('div', { class: 'tab-body' });
  const modeGrid = el('div', { class: 'mode-grid' });
  const botSummary = el('button', { class: 'disclosure', type: 'button' });
  const botPanel = el('div', { class: 'bot-selector', hidden: true });
  const advancedPanel = el('div', { class: 'advanced', hidden: true });
  const ackInput = el('input', { type: 'checkbox', id: 'ownership-ack' });
  const submit = el('button', { class: 'btn btn--primary', disabled: true }, ['Create scan']);

  const advanced = {
    renderConcurrency: el('input', { class: 'input input--sm', type: 'number', min: '1', max: '16', value: '6' }),
    perDomainRps: el('input', { class: 'input input--sm', type: 'number', min: '1', max: '50', value: '10' }),
    fetchTimeoutMs: el('input', { class: 'input input--sm', type: 'number', min: '1000', step: '1000', value: '15000' }),
    screenshots: el('input', { type: 'checkbox' }),
    rawHtml: el('input', { type: 'checkbox' }),
    renderedHtml: el('input', { type: 'checkbox' }),
  };

  function refreshValidity() {
    const result = state.validation;
    validitySummary.replaceChildren();
    if (!result) return;

    if (crawling()) {
      validitySummary.append(el('span', {
        text: result.validCount ? 'Start URL OK — the crawl finds the rest by following links' : 'Not a valid URL',
      }));
      if (!nameInput.value && result.validCount) nameInput.value = `${result.domains[0]} crawl ${new Date().toISOString().slice(0, 10)}`;
      renderModes();
      refreshSubmit();
      return;
    }
    const parts = [`${fmt.int(result.validCount)} ${result.validCount === 1 ? 'URL' : 'URLs'}`];
    if (result.duplicates) parts.push(`${result.duplicates} duplicates removed`);
    if (result.invalidCount) parts.push(`${fmt.int(result.invalidCount)} invalid`);
    validitySummary.append(el('span', { text: parts.join(' · ') }));

    if (result.invalidCount) {
      validitySummary.append(el('button', {
        class: 'chip-link',
        type: 'button',
        onclick: () => notify.warn(`First invalid line: ${result.invalid[0].input}`, result.invalid[0].reason),
      }, ['show invalid']));
    }
    if (result.domains.length > 1) {
      validitySummary.append(el('span', { class: 'dim', text: ` · ${result.domains.length} domains` }));
    }
    if (!nameInput.value && result.validCount) nameInput.value = `${result.domains[0]} ${new Date().toISOString().slice(0, 10)}`;
    renderModes();
    refreshSubmit();
  }

  const validate = debounce(async () => {
    const raw = crawling() ? crawlOptions?.startUrl.value ?? '' : textarea.value;
    if (!raw.trim()) {
      state.urlCount = 0;
      state.validation = null;
      validitySummary.replaceChildren();
      refreshSubmit();
      return;
    }
    try {
      state.validation = await api.validateUrls(raw);
      // The pasted text is what gets submitted; the server parses and normalises
      // it again at creation. Keeping a copy of every normalised URL here was a
      // megabyte of state for a screen that shows a count.
      state.urlCount = state.validation.validCount;
      refreshValidity();
    } catch (err) {
      notifyError(err, 'URL validation failed');
    }
  }, 180);

  disposer.listen(textarea, 'input', validate);
  if (crawlOptions) disposer.listen(crawlOptions.startUrl, 'input', validate);

  function renderModes() {
    modeGrid.replaceChildren();
    const count = state.urlCount;
    for (const mode of MODES) {
      // Exactly what the server will probe for this mode and this selection.
      const botCount = resolveBots(bots, mode.id, state.botKeys).length;
      const ms = estimateMs({
        mode: mode.id, urlCount: count, botCount,
        totalBots: bots.length, coreBots: bots.filter(bot => bot.isCore).length,
      });
      const card = el('label', { class: `mode-card${state.mode === mode.id ? ' is-active' : ''}` }, [
        el('input', {
          type: 'radio',
          name: 'mode',
          value: mode.id,
          checked: state.mode === mode.id,
          onchange: () => {
            state.mode = mode.id;
            renderModes();
            renderBotSelector();
          },
        }),
        el('span', { class: 'mode-label', text: mode.label }),
        el('span', { class: 'mode-detail dim', text: modeDetail(mode.id, botCount) }),
        // A crawl's size is unknown until it runs; a one-URL estimate would read "~0s".
        el('span', { class: 'mode-eta mono', text: ms && !crawling() ? `~${fmt.duration(ms)} · ${botCount} bots` : `${botCount} bots` }),
      ]);
      modeGrid.append(card);
    }
  }

  function renderBotSelector() {
    const active = effectiveBots();
    botSummary.textContent = `${active.size} of ${bots.length} bots selected`;
    botPanel.replaceChildren();

    for (const tier of ['search', 'ai', 'social', 'control']) {
      const tierBots = bots.filter(bot => bot.tier === tier);
      if (!tierBots.length) continue;

      const group = el('fieldset', { class: 'bot-group' }, [
        el('legend', {}, [
          el('span', { text: `${tier} (${tierBots.length})` }),
          tier === 'control' ? null : el('button', {
            class: 'chip-link',
            type: 'button',
            onclick: () => {
              const allOn = tierBots.every(bot => active.has(bot.key));
              editBots(keys => {
                for (const bot of tierBots) {
                  if (allOn) keys.delete(bot.key);
                  else keys.add(bot.key);
                }
              });
            },
          }, ['toggle all']),
        ]),
      ]);

      for (const bot of tierBots) {
        const locked = bot.key === 'chrome-baseline';
        group.append(el('label', { class: `bot-check${locked ? ' is-locked' : ''}` }, [
          el('input', {
            type: 'checkbox',
            checked: active.has(bot.key),
            disabled: locked,
            title: locked ? 'The Chrome control is always fetched — cloaking detection depends on it' : null,
            onchange: event => {
              editBots(keys => (event.target.checked ? keys.add(bot.key) : keys.delete(bot.key)));
            },
          }),
          el('span', { text: bot.name }),
          locked ? el('em', { class: 'micro dim', text: 'locked' }) : null,
        ]));
      }
      botPanel.append(group);
    }
  }

  function refreshSubmit() {
    submit.disabled = state.busy || !state.urlCount || !state.ownershipAck;
  }

  function buildTab() {
    tabBody.replaceChildren();
    if (crawling()) {
      tabBody.append(crawlOptions ? crawlOptions.el : emptyState('Crawl settings could not be loaded — paste URLs instead.'));
      if (crawlOptions) tabBody.append(validitySummary);
      return;
    }
    if (state.tab === 'paste') {
      tabBody.append(textarea, validitySummary);
      return;
    }
    if (state.tab === 'upload') {
      const file = el('input', { class: 'input', type: 'file', accept: '.txt,.csv,text/plain,text/csv' });
      disposer.listen(file, 'change', async () => {
        const chosen = file.files?.[0];
        if (!chosen) return;
        textarea.value = await chosen.text();
        state.tab = 'paste';
        renderTabs();
        validate();
      });
      tabBody.append(file, el('p', { class: 'dim micro', text: 'One URL per line, or a CSV whose first column is the URL.' }));
      return;
    }

    const domain = el('input', { class: 'input', type: 'text', placeholder: 'example.com' });
    const status = el('p', { class: 'dim mono' });
    const discover = el('button', { class: 'btn', type: 'button' }, ['Discover sitemap']);
    disposer.listen(discover, 'click', async () => {
      if (!domain.value.trim()) return;
      discover.disabled = true;
      status.textContent = 'Fetching robots.txt and sitemaps…';
      try {
        const result = await api.discoverSitemap(domain.value.trim());
        textarea.value = result.urls.join('\n');
        status.textContent = result.count
          ? `${fmt.int(result.count)} URLs from ${result.sitemaps.length} sitemap file(s)`
          : 'No sitemap found — that is itself a finding. Paste URLs instead.';
        for (const warning of result.warnings) notify.warn(warning);
        state.tab = 'paste';
        renderTabs();
        validate();
      } catch (err) {
        notifyError(err, 'Sitemap discovery failed');
        status.textContent = '';
      } finally {
        discover.disabled = false;
      }
    });
    tabBody.append(el('div', { class: 'row' }, [domain, discover]), status);
  }

  const tabBar = el('div', { class: 'tabs', role: 'tablist' });
  function renderTabs() {
    tabBar.replaceChildren();
    for (const tab of TABS) {
      tabBar.append(el('button', {
        class: `tab${state.tab === tab.id ? ' is-active' : ''}`,
        role: 'tab',
        'aria-selected': String(state.tab === tab.id),
        type: 'button',
        onclick: () => {
          state.tab = tab.id;
          renderTabs();
          // The count shown and submitted must describe the active tab's input.
          validate();
        },
      }, [tab.label]));
    }
    buildTab();
  }

  disposer.listen(ackInput, 'change', () => {
    state.ownershipAck = ackInput.checked;
    refreshSubmit();
  });

  disposer.listen(submit, 'click', async () => {
    state.busy = true;
    refreshSubmit();
    try {
      const crawl = crawling() ? crawlOptions.values() : null;
      const scan = await api.createScan({
        name: nameInput.value.trim() || null,
        urls: crawl ? crawl.startUrl : textarea.value,
        mode: state.mode,
        // null means "use this mode's default", which is what the server expects.
        botKeys: state.botKeys ? [...state.botKeys] : null,
        ownershipAck: state.ownershipAck,
        config: {
          engine: {
            renderConcurrency: Number(advanced.renderConcurrency.value),
            perDomainRps: Number(advanced.perDomainRps.value),
            fetchTimeoutMs: Number(advanced.fetchTimeoutMs.value),
          },
          capture: {
            screenshots: advanced.screenshots.checked,
            rawHtml: advanced.rawHtml.checked,
            renderedHtml: advanced.renderedHtml.checked,
          },
          ...(crawl ? { crawl: crawl.crawl } : {}),
        },
      });
      await api.startScan(scan.id);
      notify.ok(`Scan #${scan.id} started`, crawl ? 'Following links from the start URL' : `${fmt.int(scan.urlTotal)} URLs`);
      navigate(`/scans/${scan.id}/progress`);
    } catch (err) {
      notifyError(err, 'Could not create the scan');
      state.busy = false;
      refreshSubmit();
    }
  });

  root.append(
    el('h1', { class: 'page-title', text: 'New scan' }),

    el('section', { class: 'form-step' }, [
      el('label', { class: 'card-label', for: 'scan-name', text: 'Name' }),
      nameInput,
    ]),

    el('section', { class: 'form-step' }, [
      el('div', { class: 'card-label', text: 'URLs' }),
      tabBar,
      tabBody,
    ]),

    el('section', { class: 'form-step' }, [
      el('div', { class: 'card-label', text: 'Mode' }),
      modeGrid,
    ]),

    el('section', { class: 'form-step' }, [
      el('div', { class: 'card-label', text: 'Bots' }),
      botSummary,
      botPanel,
    ]),

    el('section', { class: 'form-step' }, [
      el('button', {
        class: 'disclosure',
        type: 'button',
        onclick: () => {
          advancedPanel.hidden = !advancedPanel.hidden;
        },
      }, ['Advanced']),
      advancedPanel,
    ]),

    el('section', { class: 'form-step' }, [
      el('label', { class: 'ack' }, [
        ackInput,
        el('span', { text: 'I own this site or have permission to crawl it.' }),
      ]),
      el('p', { class: 'dim micro', text: 'A deep scan of 1,000 URLs sends around 38,000 requests. The per-domain rate cap and Retry-After are enforced, but the responsibility is yours.' }),
      submit,
    ]),
  );

  advancedPanel.append(
    el('div', { class: 'field-grid' }, [
      el('label', {}, ['Render concurrency', advanced.renderConcurrency, el('span', { class: 'dim micro', text: 'default 6' })]),
      el('label', {}, ['Requests/sec per domain', advanced.perDomainRps, el('span', { class: 'dim micro', text: 'default 10 · hard cap 50' })]),
      el('label', {}, ['Fetch timeout (ms)', advanced.fetchTimeoutMs, el('span', { class: 'dim micro', text: 'default 15000' })]),
    ]),
    el('div', { class: 'field-row' }, [
      el('label', {}, [advanced.screenshots, 'Capture screenshots']),
      el('label', {}, [advanced.rawHtml, 'Capture raw HTML']),
      el('label', {}, [advanced.renderedHtml, 'Capture rendered HTML']),
    ]),
    el('p', { class: 'dim micro', text: 'Capturing HTML enables the raw-vs-rendered diff viewer. Screenshots dominate disk usage.' }),
  );

  disposer.listen(botSummary, 'click', () => {
    botPanel.hidden = !botPanel.hidden;
  });

  renderTabs();
  renderModes();
  renderBotSelector();

  if (!bots.length) root.append(emptyState('The bot registry is empty — run the migration.'));

  return {
    el: root,
    destroy: () => {
      disposer.dispose();
      crawlOptions?.destroy();
    },
    title: 'New scan',
  };
}
