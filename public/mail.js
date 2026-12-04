// Mail desk screens (#/c/mail…): the shared mailboxes handled inside ONE Desk. Shown only when the campus has the
// Mail desk on (Tenants → Features) and the person has a mail role; otherwise nothing here is ever drawn.
//   #/c/mail              mail list by lane (Important, Needs reply, Review, Auto, Noise) with SLA chips
//   #/c/mail/t/1001       one thread (MAIL-1001): the messages, reply box (sent from the mailbox), notes, status, Forward to service
//   #/c/mail/confirm      auto-replies waiting for a click
//   #/c/mail/settings     mailboxes, officers, response targets, templates, rules, AI providers
// Nodal officers also see their mail rows on the desk Home, in the same table as their tickets (mailRows / mailCards below).
// app.js hands in its helpers so this file looks and behaves like the rest of ONE Desk.
//   mail/core.js           shared bits, the helpers app.js hands in (initMail), and the rows and cards for the desk Home
//   mail/home.js           the mail list and the page router (mailPage)
//   mail/thread.js         one thread: messages, reply, notes, forward to a service
//   mail/confirm.js        auto-replies waiting for a click
//   mail/settings.js       mailboxes, officers, targets, templates, rules; connections.js, budget-backup.js beside it
//   mail/hr.js             candidates and their applications;  preview.js  the reply preview;  start.js  first-run and off pages
export { initMail, slaChip, mailTag, mailFilter, mailCounts, mailRows, mailCards } from './mail/core.js';
export { mailPage } from './mail/home.js';
