import { BUNDLED_AVS_PRESET_CREDITS } from './avs/third-party-credits.generated.ts';
import { REMASTERED_PRESET_CREDITS } from './avs/remastered-credits.generated.ts';

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
};

/** Add the release credits dialog to the standalone Player's options dialog. */
export function installCreditsUI(): void {
  const trigger = document.getElementById('player-credits');
  if (!(trigger instanceof HTMLButtonElement) || document.getElementById('player-credits-dialog')) return;

  const dialog = make('dialog');
  dialog.id = 'player-credits-dialog';
  dialog.setAttribute('aria-labelledby', 'player-credits-title');
  Object.assign(dialog.style, {
    width: 'min(44rem, calc(100% - 2rem))',
    maxHeight: 'min(80vh, 48rem)',
    overflow: 'auto',
    color: '#eee',
    background: '#171717',
    border: '1px solid #626262',
    borderRadius: '4px',
    padding: '1rem',
  });

  const heading = make('div');
  heading.style.display = 'flex';
  heading.style.alignItems = 'center';
  heading.style.justifyContent = 'space-between';
  const title = make('h2', 'Credits & licences');
  title.id = 'player-credits-title';
  const close = make('button', 'Close');
  close.type = 'button';
  close.addEventListener('click', () => dialog.close());
  heading.append(title, close);

  const intro = make('p', 'AAAVS code is MIT licensed. Third-party works retain their own terms. Seven credited AVS presets are bundled as they are, and the REMASTERED set is each original author work with a renderer marker added; both lists are below.');
  const list = make('ul');
  for (const credit of BUNDLED_AVS_PRESET_CREDITS) {
    const item = make('li');
    const details = make('details');
    const summary = make('summary', `${credit.name} — ${credit.author}`);
    const site = make('a', credit.site);
    site.href = `https://${credit.site}`;
    site.target = '_blank';
    site.rel = 'noopener noreferrer';
    const notice = make('pre', credit.notice);
    notice.style.whiteSpace = 'pre-wrap';
    notice.style.overflowWrap = 'anywhere';
    details.append(summary, site, notice);
    item.append(details);
    list.append(item);
  }

  const remastered = make('details');
  remastered.append(make('summary', `REMASTERED presets (${REMASTERED_PRESET_CREDITS.length}): original authors`));
  remastered.append(make('p', 'Each preset is credited to its original author. No formal licence is on record for these; rows marked below carry an author notice that limits reuse or asks for credit.'));
  const remasteredList = make('ul');
  for (const credit of REMASTERED_PRESET_CREDITS) {
    const row = make('li', `${credit.title} — ${credit.author}${credit.credit ? ` (${credit.credit})` : ''}${credit.flag ? ` [${credit.flag}]` : ''}`);
    remasteredList.append(row);
  }
  remastered.append(remasteredList);

  const fullNotice = make('p');
  const link = make('a', 'Read all third-party notices and licences');
  link.href = 'THIRD-PARTY-NOTICES.md';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  fullNotice.append(link);
  dialog.append(heading, intro, list, remastered, fullNotice);
  document.body.append(dialog);
  trigger.addEventListener('click', () => dialog.showModal());
}