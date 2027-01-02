// A page with the packed library. Its address says which app it is, who is signed in and where to send.
import { findings } from '/findings/index.js';

const query = new URLSearchParams(location.search);
const collector = query.get('collector');
// The library has a public default, so a page without an address does not start it.
if (collector) {
  findings.start({ app: query.get('app'), collector });
  findings.identify(query.get('person'), { backups: 's3' });
}

const done = document.querySelector('[data-testid=done]');
const on = (id, use) =>
  document.querySelector(`[data-testid=${id}]`).addEventListener('click', () => {
    use();
    done.textContent = Number(done.textContent) + 1;
  });

on('export-pdf', () => findings.track('note.exported', 12, { format: 'pdf', variant: 'B' }));
on('export-text', () => findings.track('note.exported', 3, { format: 'text', variant: 'A' }));
on('pin', () => findings.track('note.pinned'));

document.body.dataset.ready = 'true';
