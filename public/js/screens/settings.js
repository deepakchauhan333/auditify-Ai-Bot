import { el, fmt, createDisposer } from '../util.js';
import { api } from '../api.js';
import { botPill, emptyState, panel } from '../components/ui.js';
import { notify, notifyError } from '../components/toast.js';

const TABS = ['Bots', 'Scoring', 'Engine', 'Capture', 'Telegram', 'Safety', 'About'];

/** S10 — Settings. */
export async function settingsScreen() {
  const disposer = createDisposer();
  let settings;
  let weights;
  let bots = [];
  let telegram = { hasToken: false, chatId: null, allowedChatIds: [] };

  try {
    [settings, weights, bots, telegram] = await Promise.all([
      api.settings(),
      api.weights(),
      api.bots().then(result => result.items),
      api.telegram(),
    ]);
  } catch (err) {
    notifyError(err, 'Could not load settings');
    return { el: emptyState('Settings could not be loaded.'), destroy: () => disposer.dispose(), title: 'Settings' };
  }

  const body = el('div', { class: 'stack' });
  const tabBar = el('div', { class: 'tabs', role: 'tablist' });
  let active = 'Bots';

  function renderTabs() {
    tabBar.replaceChildren();
    for (const tab of TABS) {
      tabBar.append(el('button', {
        class: `tab${active === tab ? ' is-active' : ''}`,
        role: 'tab',
        'aria-selected': String(active === tab),
        onclick: () => {
          active = tab;
          renderTabs();
          renderBody();
        },
      }, [tab]));
    }
  }

  /** Resolves true once the server has accepted the change. */
  async function patchConfig(patch) {
    try {
      const result = await api.saveSettings(patch);
      settings = { ...settings, config: result.config };
      notify.ok('Settings saved');
      return true;
    } catch (err) {
      notifyError(err, 'Could not save settings');
      return false;
    }
  }

  function numberField(label, path, { min, max, step = 1, hint }) {
    const [group, key] = path.split('.');
    const current = settings.config[group][key];
    const fallback = settings.defaults[group][key];
    const input = el('input', { class: 'input input--sm', type: 'number', min, max, step, value: String(current) });
    // A rejected save (a running scan freezes the engine config — 409) must
    // leave the field showing what is actually saved, not what was typed.
    const showSaved = () => {
      input.value = String(settings.config[group][key]);
    };
    disposer.listen(input, 'change', async () => {
      if (!(await patchConfig({ [group]: { [key]: Number(input.value) } }))) showSaved();
    });

    return el('label', { class: 'setting' }, [
      el('span', { class: 'setting-label', text: label }),
      input,
      el('span', { class: 'dim micro', text: `default ${fallback}${hint ? ` · ${hint}` : ''}` }),
      el('button', {
        class: 'chip-link',
        type: 'button',
        onclick: async () => {
          if (await patchConfig({ [group]: { [key]: fallback } })) input.value = String(fallback);
          else showSaved();
        },
      }, ['reset']),
    ]);
  }

  function toggleField(label, path, hint) {
    const [group, key] = path.split('.');
    const input = el('input', { type: 'checkbox', checked: settings.config[group][key] });
    disposer.listen(input, 'change', async () => {
      if (!(await patchConfig({ [group]: { [key]: input.checked } }))) input.checked = !!settings.config[group][key];
    });
    return el('label', { class: 'setting setting--toggle' }, [
      input,
      el('span', { class: 'setting-label', text: label }),
      hint ? el('span', { class: 'dim micro', text: hint }) : null,
    ]);
  }

  function botsTab() {
    const rows = bots.map(bot => el('tr', {}, [
      el('td', {}, [botPill(bot)]),
      el('td', { class: 'mono dim', text: bot.company }),
      el('td', { class: 'mono', text: bot.robotsToken }),
      el('td', { class: 'mono dim', text: bot.probeMode }),
      el('td', {}, [
        el('input', {
          type: 'checkbox',
          checked: bot.enabled,
          disabled: bot.key === 'chrome-baseline',
          title: bot.key === 'chrome-baseline' ? 'The Chrome control cannot be disabled' : 'Enabled',
          onchange: async event => {
            try {
              await api.updateBot(bot.key, { enabled: event.target.checked });
              notify.ok(`${bot.name} ${event.target.checked ? 'enabled' : 'disabled'}`);
            } catch (err) {
              event.target.checked = !event.target.checked;
              notifyError(err);
            }
          },
        }),
      ]),
      el('td', {}, [
        el('input', {
          type: 'checkbox',
          checked: bot.isCore,
          title: 'Included in standard mode on every URL',
          onchange: async event => {
            try {
              await api.updateBot(bot.key, { isCore: event.target.checked });
            } catch (err) {
              event.target.checked = !event.target.checked;
              notifyError(err);
            }
          },
        }),
      ]),
    ]));

    return panel('Bot registry', el('div', { class: 'stack' }, [
      el('p', { class: 'dim micro', text: 'A bot key is immutable — retire a bot by disabling it, never by deleting it, so historical scans stay comparable.' }),
      el('table', { class: 'dt dt--compact' }, [
        el('thead', {}, [el('tr', {}, ['Bot', 'Company', 'robots token', 'Probe', 'Enabled', 'Core'].map(header =>
          el('th', { scope: 'col' }, [header])))]),
        el('tbody', {}, rows),
      ]),
    ]));
  }

  function scoringTab() {
    const draft = structuredClone(weights);
    const sumLabel = el('span', { class: 'weight-sum mono num' });
    const saveBtn = el('button', { class: 'btn btn--primary' }, ['Save weights']);

    function refresh() {
      const total = draft.categories.reduce((sum, category) => sum + category.weight, 0);
      const categoriesValid = draft.categories.every(category =>
        Math.abs(category.checks.reduce((sum, check) => sum + check.points, 0) - category.weight) < 1e-9);
      const valid = Math.abs(total - 100) < 1e-9 && categoriesValid;
      sumLabel.textContent = `total ${fmt.num(total, 1)} / 100`;
      sumLabel.classList.toggle('is-bad', !valid);
      saveBtn.disabled = !valid;
    }

    const groups = draft.categories.map(category => {
      const checkRows = category.checks.map(check => {
        const input = el('input', { class: 'input input--sm', type: 'number', min: '0', step: '0.5', value: String(check.points) });
        disposer.listen(input, 'input', () => {
          check.points = Number(input.value) || 0;
          category.weight = category.checks.reduce((sum, entry) => sum + entry.points, 0);
          weightInput.value = String(category.weight);
          refresh();
        });
        return el('label', { class: 'setting setting--check' }, [
          el('span', { class: 'mono', text: check.id }),
          input,
        ]);
      });

      const weightInput = el('input', { class: 'input input--sm', type: 'number', value: String(category.weight), readonly: true });
      return el('fieldset', { class: 'weight-group' }, [
        el('legend', {}, [el('span', { text: category.label }), weightInput]),
        ...checkRows,
      ]);
    });

    disposer.listen(saveBtn, 'click', async () => {
      try {
        weights = await api.saveWeights(draft);
        notify.ok(`Weights saved as version ${weights.version}`, 'Existing scans keep their stored version — rescore to apply.');
      } catch (err) {
        notifyError(err, 'Weights rejected');
      }
    });

    refresh();
    return panel('Scoring weights', el('div', { class: 'stack' }, [
      el('p', { class: 'dim micro', text: 'Category weights must sum to exactly 100, and each category\'s check points must sum to its weight. Check ids cannot be added or removed.' }),
      el('div', { class: 'row' }, [sumLabel, saveBtn]),
      el('div', { class: 'weight-grid' }, groups),
    ]));
  }

  function engineTab() {
    return panel('Engine', el('div', { class: 'stack' }, [
      numberField('Render concurrency', 'engine.renderConcurrency', { min: 1, max: 16 }),
      numberField('Fetch concurrency', 'engine.fetchConcurrency', { min: 1, max: 64 }),
      numberField('Requests per second, per domain', 'engine.perDomainRps', { min: 1, max: 50, hint: 'hard cap 50' }),
      numberField('Render timeout (ms)', 'engine.renderTimeoutMs', { min: 1000, step: 1000 }),
      numberField('Fetch timeout (ms)', 'engine.fetchTimeoutMs', { min: 1000, step: 1000 }),
      numberField('Settle delay after load (ms)', 'engine.settleMs', { min: 0, step: 100 }),
      numberField('Recycle a browser context after N pages', 'engine.contextRecycleAfter', { min: 1, max: 500 }),
      numberField('Retries per URL', 'engine.retries', { min: 0, max: 5 }),
      el('p', { class: 'dim micro', text: 'Engine settings cannot be changed while a scan is running — a scan freezes its configuration at creation.' }),
    ]));
  }

  function captureTab() {
    return panel('Capture', el('div', { class: 'stack' }, [
      toggleField('Screenshots', 'capture.screenshots', 'dominates disk usage'),
      toggleField('Raw HTML', 'capture.rawHtml', 'required for the diff viewer'),
      toggleField('Rendered HTML', 'capture.renderedHtml', 'required for the diff viewer'),
      el('p', { class: 'dim micro', text: 'HTML and screenshots are written to data/ as files. Only their paths go into the database.' }),
    ]));
  }

  function telegramTab() {
    const tokenInput = el('input', {
      class: 'input', type: 'password', autocomplete: 'off', spellcheck: 'false',
      placeholder: telegram.hasToken ? 'A token is set — type a new one to replace it' : '123456789:AA…',
    });
    const chatInput = el('input', { class: 'input mono', value: telegram.chatId ?? '', placeholder: '-1001234567890' });
    const allowedInput = el('input', {
      class: 'input mono',
      value: (telegram.allowedChatIds ?? []).join(', '),
      placeholder: '-1001234567890, -1009876543210',
    });
    const status = el('p', { class: 'dim micro' });

    async function save() {
      const patch = {
        chatId: chatInput.value.trim() || null,
        allowedChatIds: allowedInput.value.split(',').map(value => value.trim()).filter(Boolean),
        enabled: true,
      };
      // An empty box means "leave it alone", never "clear the token" — otherwise
      // saving a chat id would silently wipe a working token.
      if (tokenInput.value.trim()) patch.botToken = tokenInput.value.trim();

      try {
        telegram = await api.saveTelegram(patch);
        tokenInput.value = '';
        notify.ok('Telegram settings saved');
        renderBody();
      } catch (err) {
        notifyError(err, 'Could not save Telegram settings');
      }
    }

    async function test() {
      status.textContent = 'Testing…';
      try {
        const result = await api.testTelegram(chatInput.value.trim() || null);
        status.textContent = result.delivered
          ? `Connected as @${result.bot} — a test message was posted to that chat.`
          : `Token works (@${result.bot}). Set a chat id to post there.`;
      } catch (err) {
        status.textContent = err.code === 'CHAT_NOT_FOUND'
          ? 'That chat id was not found. Add the bot to the group first, then send /chatid there.'
          : `Failed: ${err.message}`;
      }
    }

    function textField(label, input, hint) {
      return el('label', { class: 'setting setting--stacked' }, [
        el('span', { class: 'setting-label', text: label }),
        input,
        el('span', { class: 'dim micro', text: hint }),
      ]);
    }

    function postOnCompleteToggle() {
      const input = el('input', { type: 'checkbox', checked: telegram.postOnComplete !== false });
      disposer.listen(input, 'change', async () => {
        try {
          telegram = await api.saveTelegram({ postOnComplete: input.checked });
        } catch (err) {
          input.checked = !input.checked;
          notifyError(err, 'Could not save Telegram settings');
        }
      });
      return el('label', { class: 'setting setting--toggle' }, [
        input,
        el('span', { class: 'setting-label', text: 'Post automatically when a scan finishes' }),
      ]);
    }

    return panel('Telegram', el('div', { class: 'stack' }, [
      el('p', { class: 'dim micro', text: 'Post audit results straight into a group. The bot polls Telegram outbound — nothing listens for inbound connections, so the server stays loopback-only.' }),

      textField('Bot token', tokenInput,
        'From @BotFather. Stored in config.json, which is gitignored, and never returned by the API.'),
      textField('Post results to this chat', chatInput,
        'Add the bot to your group and send /chatid there to get the id. Group ids start with a minus sign.'),
      textField('Chats allowed to start scans', allowedInput,
        'Comma separated. Anyone in an allowed chat can make this machine crawl a site, so keep the list short.'),

      // Not toggleField: that saves through /api/settings, which deliberately
      // ignores the telegram key so a redacted token can never be written back
      // as the real one. This setting has to go through its own endpoint.
      postOnCompleteToggle(),

      el('div', { class: 'row' }, [
        el('button', { class: 'btn btn--primary', onclick: save }, ['Save']),
        el('button', { class: 'btn', onclick: test }, ['Test connection']),
      ]),
      status,
    ]));
  }

  function safetyTab() {
    return panel('Safety', el('div', { class: 'stack' }, [
      toggleField('Require an ownership acknowledgement', 'safety.requireOwnershipAck', 'enforced server-side'),
      toggleField('Transparent user agent', 'safety.transparentUa', `appends "${settings.config.safety.transparentUaSuffix}"`),
      toggleField('PageSpeed Insights enrichment', 'psi.enabled', 'the only feature that contacts an external service'),
      el('p', { class: 'dim micro', text: 'The per-domain rate cap is clamped to 1–50 requests per second and Retry-After is always honoured. A deep scan of 1,000 URLs sends around 38,000 requests.' }),
    ]));
  }

  function aboutTab() {
    return panel('About', el('div', { class: 'stack' }, [
      el('dl', { class: 'deflist' }, [
        el('dt', { text: 'Weights version' }), el('dd', { class: 'mono', text: weights.version }),
        el('dt', { text: 'Bots registered' }), el('dd', { class: 'mono', text: String(bots.length) }),
        el('dt', { text: 'Database' }), el('dd', { class: 'mono', text: settings.config.paths.dbFile }),
        el('dt', { text: 'Server' }), el('dd', { class: 'mono', text: `${settings.config.server.host}:${settings.config.server.port}` }),
      ]),
      el('p', { class: 'dim micro', text: 'Runs entirely on this machine. No accounts, no API keys, no cloud. The server binds to loopback only.' }),
    ]));
  }

  function renderBody() {
    const builders = {
      Bots: botsTab, Scoring: scoringTab, Engine: engineTab,
      Capture: captureTab, Telegram: telegramTab, Safety: safetyTab, About: aboutTab,
    };
    body.replaceChildren(builders[active]());
  }

  renderTabs();
  renderBody();

  const root = el('div', { class: 'screen stack' }, [
    el('h1', { class: 'page-title', text: 'Settings' }),
    tabBar,
    body,
  ]);

  return { el: root, destroy: () => disposer.dispose(), title: 'Settings' };
}
