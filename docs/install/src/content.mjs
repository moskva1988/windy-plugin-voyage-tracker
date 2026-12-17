/**
 * Texts and layout of "How to install Voyage Tracker in Windy" (EN / RU).
 * Used by scripts/install-guide.mjs: renderGuide() returns the complete HTML of one language.
 *
 * Windy control names are NOT typed here: they come from docs/install/src/shots.json, read from
 * windy.com in that language when the screenshots were taken (`--capture`), so the quoted names
 * always match the pictures. The plugin's own UI is English only.
 */

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A screenshot with minimal callouts: a thin outline round the control and a numbered circle. */
function shot(base, s, widthMm, marks) {
    const pxPerMm = s.w / widthMm;
    const r = 3.1 * pxPerMm; // circle radius 3.1 mm on paper
    const sw = 0.55 * pxPerMm; // outline 0.55 mm
    const parts = s.callouts.map((c, i) => {
        const m = marks[i] || {};
        const pad = 0.7 * pxPerMm;
        const x = c.rect.x - pad, y = c.rect.y - pad, w = c.rect.w + 2 * pad, h = c.rect.h + 2 * pad;
        let cx, cy;
        switch (m.at || 'left') {
            case 'right': cx = x + w + r + 0.6 * pxPerMm; cy = y + h / 2; break;
            case 'top-right': cx = x + w - r; cy = y - r - 0.4 * pxPerMm; break;
            case 'inside-left': cx = x + r + 1.5 * pxPerMm; cy = y + h / 2; break;
            case 'corner': cx = x + w; cy = y; break;
            case 'below': cx = x + w / 2; cy = y + h + r + 0.6 * pxPerMm; break;
            default: cx = x - r - 0.6 * pxPerMm; cy = y + h / 2;
        }
        cx = Math.min(Math.max(cx, r + sw), s.w - r - sw);
        cy = Math.min(Math.max(cy, r + sw), s.h - r - sw);
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${(1.2 * pxPerMm).toFixed(1)}" fill="none" stroke="#ff3d00" stroke-width="${sw.toFixed(2)}"/>
<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="#ffd600" stroke="#000" stroke-width="${(0.45 * pxPerMm).toFixed(2)}"/>
<text x="${cx.toFixed(1)}" y="${(cy + r * 0.4).toFixed(1)}" text-anchor="middle" font-family="Arial, sans-serif" font-weight="bold" font-size="${(r * 1.15).toFixed(1)}" fill="#000">${esc(m.label)}</text>`;
    });
    return `<div class="shot" style="width:${widthMm}mm"><img src="${base}/${s.file}" alt="">
<svg viewBox="0 0 ${s.w} ${s.h}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">${parts.join('\n')}</svg></div>`;
}

function step(n, title, body, picture, below = '') {
    return `<section class="step"><div class="num">${n}</div><div class="txt"><h2>${title}</h2>${body}</div><div>${picture}</div>${below ? `<div class="below">${below}</div>` : ''}</section>`;
}

const PATTERN = 'https://windy-plugins.com/<wbr>&lt;number&gt;/<wbr>windy-plugin-voyage-tracker/<wbr>&lt;version&gt;/<wbr>plugin.min.js';

/** Per-language words. `q(x)` quotes a Windy control name; in Russian it adds the English name. */
function words(lang, ui, enUi) {
    if (lang === 'en') {
        const q = (x, wrap) => `<span class="${wrap ? 'ui-wrap' : 'ui'}">“${esc(x)}”</span>`;
        return {
            q,
            htmlLang: 'en',
            title: 'How to install Voyage Tracker in Windy',
            what: 'Voyage Tracker is a free plugin for Windy.com: load the passage plan from the ECDIS and see where the ship will be as you move the Windy forecast timeline.',
            need: '<b>You need:</b> a computer with internet, a web browser, and the install link you received with this file.',
            s1t: 'Open Windy and log in',
            s1: `<p>Open <b>www.windy.com</b> in the web browser on a computer and click ${q(ui.login)} at the top right.</p>
<p>A free Windy account is enough. Windy installs plugins only for logged-in users and keeps them with your account.</p>`,
            s2t: 'Open the plugin page',
            s2: `<p>Click the red ${q(ui.menu)} button at the top right, then ${q(ui.installWindyPlugin)}.</p>
<p class="alt">Or type <b>windy.com/plugins</b> in the address bar.</p>`,
            s3t: 'Choose to load from a link',
            s3: `<p>At the top of the ${q(ui.galleryTitle)} panel click ${q(ui.loadUrl, true)}.</p>`,
            s4t: 'Paste the install link',
            s4link: `<p>Click in the field ${q(ui.urlLabel)}, delete what is there and paste this link (select it below and copy):</p>`,
            s4: `<p>Click in the field ${q(ui.urlLabel)}, delete what is there and paste <b>the link you received with this file</b>. It looks like this:</p>
<p class="url">${PATTERN}</p>`,
            s5t: 'Install',
            s5: `<p>Press ${q(ui.installUntrusted, true)}. Windy answers: “${esc(ui.lang.PLUGINS_INSTALLED)}”.</p>
<p class="alt">If you see “${esc(ui.lang.PLUGINS_ERROR_INSTALLING)}”, check the link and that you are logged in.</p>
<div class="note"><b>Why “untrusted”?</b>Windy shows this warning for every plugin installed from a link rather than from its public gallery. Voyage Tracker is open source (MIT). Install it only from the link given by the author.</div>`,
            s6t: 'Open Voyage Tracker',
            s6: about => `<p>Open the ${q(ui.menu)} again: Voyage Tracker is now in it. You can also go to <b>windy.com/plugin/voyage-tracker</b>.</p>
<p>First thing to do: open the last tab ${q(about)} <b>(A)</b> and press ${q('How to use — illustrated guide', true)} <b>(B)</b>.</p>`,
            goodT: 'Good to know',
            good: support => [
                'Works in a web browser on a computer. A phone or tablet browser can also be used; the Windy app may not show plugins.',
                `Always log in with the same Windy account: the plugin stays with that account.`,
                `Updates: when a new version is out, Voyage Tracker shows <b>“New version”</b> under its status box — press <b>“Update”</b>. A new link from the author can also be installed the same way (steps 3–5); it replaces the old version.`,
                `To remove it: ${q(ui.menu)} → ${q(ui.installWindyPlugin)}; if Voyage Tracker is listed there, click it and choose ${q(ui.lang.PLUGINS_UNINSTALL)}.`,
                '<span class="nav">Not for navigation</span> — always use official charts and publications.',
            ],
            support: url => `Voyage Tracker is free. Support the project: <a href="${esc(url)}">${esc(url.replace(/^https?:\/\//, '').replace(/[?#].*$/, '').replace(/\/$/, ''))}</a>`,
            credit: 'Screenshots © Windy.com',
            pageOf: (a, b) => `Voyage Tracker — install guide · page ${a} of ${b}`,
        };
    }
    const q = (x, wrap, en) => `<span class="${wrap ? 'ui-wrap' : 'ui'}">«${esc(x)}»</span>${en ? ` <span class="en">(${esc(en)})</span>` : ''}`;
    return {
        q,
        htmlLang: 'ru',
        title: 'Как установить Voyage Tracker в Windy',
        what: 'Voyage Tracker — бесплатный плагин для Windy.com: загрузите план перехода из ЭКНИС и смотрите, где будет судно, передвигая шкалу времени прогноза Windy.',
        need: '<b>Понадобится:</b> компьютер с интернетом, веб-браузер и ссылка для установки, которую вы получили вместе с этим файлом.',
        s1t: 'Откройте Windy и войдите',
        s1: `<p>Откройте <b>www.windy.com</b> в браузере на компьютере и нажмите ${q(ui.login, false, enUi.login)} справа вверху.</p>
<p>Хватит бесплатной учётной записи Windy. Плагины Windy устанавливает только после входа и хранит их в вашей учётной записи.</p>`,
        s2t: 'Откройте страницу плагинов',
        s2: `<p>Нажмите красную кнопку ${q(ui.menu, false, enUi.menu)} справа вверху, затем ${q(ui.installWindyPlugin, true, enUi.installWindyPlugin)}.</p>
<p class="alt">Или наберите в адресной строке <b>windy.com/plugins</b>.</p>`,
        s3t: 'Выберите загрузку по ссылке',
        s3: `<p>Вверху панели ${q(ui.galleryTitle)} нажмите ${q(ui.loadUrl, true, enUi.loadUrl)}.</p>`,
        s4t: 'Вставьте ссылку для установки',
        s4link: `<p>Щёлкните в поле ${q(ui.urlLabel, false, enUi.urlLabel)}, сотрите то, что там написано, и вставьте эту ссылку (выделите её ниже и скопируйте):</p>`,
        s4: `<p>Щёлкните в поле ${q(ui.urlLabel, false, enUi.urlLabel)}, сотрите то, что там написано, и вставьте <b>ссылку, которую вы получили вместе с этим файлом</b>. Она выглядит так:</p>
<p class="url">${PATTERN}</p>`,
        s5t: 'Установите',
        s5: `<p>Нажмите ${q(ui.installUntrusted, true, enUi.installUntrusted)}. Windy ответит: «${esc(ui.lang.PLUGINS_INSTALLED)}».</p>
<p class="alt">Если появится «${esc(ui.lang.PLUGINS_ERROR_INSTALLING)}», проверьте ссылку и что вы вошли в Windy.</p>
<div class="note"><b>Почему «непроверенный»?</b>Это предупреждение Windy показывает для любого плагина, установленного по ссылке, а не из общей галереи. У Voyage Tracker открытый исходный код (MIT). Устанавливайте его только по ссылке от автора.</div>`,
        s6t: 'Откройте Voyage Tracker',
        s6: about => `<p>Снова откройте ${q(ui.menu, false, enUi.menu)}: Voyage Tracker теперь там. Можно и так: <b>windy.com/plugin/voyage-tracker</b>.</p>
<p>Первым делом откройте последнюю вкладку <span class="ui">«${esc(about)}»</span> <b>(A)</b> и нажмите <span class="ui-wrap">«How to use — illustrated guide»</span> <b>(B)</b> — иллюстрированное руководство. Сам плагин на английском.</p>`,
        goodT: 'Полезно знать',
        good: support => [
            'Работает в браузере на компьютере. Можно и в браузере телефона или планшета; в приложении Windy плагинов может не быть.',
            'Входите всегда под одной и той же учётной записью Windy: плагин хранится в ней.',
            `Обновления: когда выйдет новая версия, Voyage Tracker покажет под строкой состояния <b>«New version»</b> — нажмите <b>«Update»</b>. Новую ссылку от автора можно установить и так же, как в первый раз (шаги 3–5), — она заменит старую версию.`,
            `Как удалить: ${q(ui.menu)} → ${q(ui.installWindyPlugin, true)}; если Voyage Tracker есть в этом списке, нажмите на него и выберите ${q(ui.lang.PLUGINS_UNINSTALL, false, enUi.lang.PLUGINS_UNINSTALL)}.`,
            '<span class="nav">Не для навигации</span> — всегда пользуйтесь официальными картами и пособиями.',
        ],
        support: url => `Voyage Tracker бесплатен. Поддержать проект: <a href="${esc(url)}">${esc(url.replace(/^https?:\/\//, '').replace(/[?#].*$/, '').replace(/\/$/, ''))}</a>`,
        credit: 'Снимки экрана © Windy.com',
        pageOf: (a, b) => `Voyage Tracker — установка · стр. ${a} из ${b}`,
    };
}

export function renderGuide({ lang, data, css, link, supportUrl, shotsUrl }) {
    const L = data.languages[lang];
    const ui = L.ui;
    const sh = L.shots;
    const w = words(lang, ui, data.languages.en.ui);
    const base = `${shotsUrl}/${lang}`;
    const common = `${shotsUrl}/common`;
    const p = data.plugin;

    const steps1 = [
        step(1, w.s1t, w.s1, shot(base, sh.login, 92, [{ label: '1' }])),
        step(2, w.s2t, w.s2, shot(base, sh.menu, 94, [{ label: '2' }])),
        step(3, w.s3t, w.s3, shot(base, sh.gallery, 84, [{ label: '3', at: 'right' }])),
        step(4, w.s4t, link ? w.s4link : w.s4, shot(base, sh.url, 84, [{ label: '4', at: 'top-right' }]),
            link ? `<div class="linkbox"><a href="${esc(link)}">${esc(link)}</a></div>` : ''),
    ];
    const steps2 = [
        step(5, w.s5t, w.s5, shot(base, sh.install, 72, [{ label: '5', at: 'right' }])),
        step(6, w.s6t, w.s6(p.aboutText), shot(common, p, 78, [{ label: 'A', at: 'top-right' }, { label: 'B', at: 'inside-left' }])),
    ];
    const good = `<div class="good"><h3>${w.goodT}</h3><ul>${w.good().map(x => `<li>${x}</li>`).join('')}</ul>
${supportUrl ? `<div class="support">${w.support(supportUrl)}</div>` : ''}</div>`;
    const foot = n => `<div class="foot"><span>${w.credit}</span><span>${w.pageOf(n, 2)}</span></div>`;

    return `<!doctype html><html lang="${w.htmlLang}"><head><meta charset="utf-8"><title>${esc(w.title)}</title><style>${css}</style></head><body>
<div class="page">
<header class="head"><h1>${w.title}</h1><p class="what">${w.what}</p></header>
<p class="need">${w.need}</p>
${steps1.join('\n')}
${foot(1)}
</div>
<div class="page">
${steps2.join('\n')}
${good}
${foot(2)}
</div>
</body></html>`;
}
