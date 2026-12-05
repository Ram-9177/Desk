import crypto from 'node:crypto';
import { all, insert, now, one, run, uid } from '../../db.ts';
import * as L from './mail-logic.ts';
import { kindOf } from '../../lib/images.ts';
import { HttpErr, S, notFound } from './ctx.ts';
import { graph, mbox } from './graph.ts';
import { note } from './send.ts';
import { graphBytes } from './hr.ts';
import { drive, drivePutAt } from './onedrive.ts';
import { audit } from './setup.ts';
import { threadFor } from './access.ts';

/* ================= Mail attachments kept in OneDrive (a tick per mailbox) ================= */
// Each attachment (not inline pictures; up to 25 MB; no programs or scripts) goes to <files folder>/<mailbox>/<year>/<mail number>/<file>.
// The same file is stored once per campus. They open from the mail page, through ONE Desk only (no share links).
export async function keepAttachments(ch, p) {
  const inb = await one('SELECT * FROM mail.inbound_emails WHERE id=?', p.inbound_id);
  if (!inb) return;
  const t = await one('SELECT ref FROM mail.threads WHERE id=?', inb.thread_id),
    d = await drive();
  if (!d?.account) {
    await note(inb.thread_id, 'This mail has attachments, but OneDrive is not connected, so they stay in Outlook only. Connect it on Mail → Settings.');
    return;
  }
  const list =
    (await graph('GET', `${mbox(ch.address)}/messages/${encodeURIComponent(inb.provider_message_id)}/attachments?$select=id,name,contentType,size,isInline`))
      .value || [];
  const refused: any[] = [];
  for (const a of list.filter(a => (a['@odata.type'] || '#microsoft.graph.fileAttachment') === '#microsoft.graph.fileAttachment' && !a.isInline)) {
    const why = L.attachmentRefusal(a.name, a.size);
    if (why) {
      refused.push(`${a.name} (${why})`);
      continue;
    }
    const { buf } = await graphBytes(
      `${mbox(ch.address)}/messages/${encodeURIComponent(inb.provider_message_id)}/attachments/${encodeURIComponent(a.id)}/$value`,
    );
    if (buf.length > L.ATTACH_MAX || L.isProgram(buf)) {
      refused.push(`${a.name} (${buf.length > L.ATTACH_MAX ? 'over 25 MB' : 'a program'})`);
      continue;
    }
    const sha = crypto.createHash('sha256').update(buf).digest('hex'),
      mime = L.mimeOf(a.name, a.contentType);
    let f = await one('SELECT * FROM mail.stored_files WHERE tenant_id=? AND sha256=?', ch.tenant_id, sha);
    if (!f) {
      const full = `${d.files_folder || 'Mail files'}/${L.safeName(ch.address)}/${now().slice(0, 4)}/${t.ref}/${L.safeName(a.name)}`,
        r = await drivePutAt(d.account, full, buf, mime, 'rename');
      try {
        f = await insert('mail.stored_files', {
          id: uid(),
          tenant_id: ch.tenant_id,
          account: d.account,
          external_id: r.id,
          path: full,
          file_name: L.safeName(a.name),
          mime,
          size_bytes: buf.length,
          sha256: sha,
          source_email_id: inb.id,
          created_at: now(),
        });
      } catch (e) {
        if (e.code !== '23505') throw e;
        await graph('DELETE', `${mbox(d.account)}/drive/items/${encodeURIComponent(r.id)}`).catch(() => {});
        f = await one('SELECT * FROM mail.stored_files WHERE tenant_id=? AND sha256=?', ch.tenant_id, sha);
      }
    }
    await run('INSERT INTO mail.message_files (inbound_id, file_id) VALUES (?, ?) ON CONFLICT DO NOTHING', inb.id, f.id);
  }
  if (refused.length) await note(inb.thread_id, `Not kept in OneDrive (open them in Outlook if needed): ${refused.join(', ')}.`);
}
// with Forward to service: the mail's photos and PDFs go with the desk ticket, by the desk's own rules (at most 4, photos and PDFs, 5 MB each)
export async function filesForDesk(threadId) {
  const rows = await all(
    `SELECT DISTINCT f.* FROM mail.message_files mf JOIN mail.inbound_emails i ON i.id=mf.inbound_id JOIN mail.stored_files f ON f.id=mf.file_id
      WHERE i.thread_id=? AND f.size_bytes <= ? ORDER BY f.created_at LIMIT 12`,
    threadId,
    5 * 1024 * 1024,
  );
  const out: any[] = [],
    skipped: any[] = [];
  for (const f of rows) {
    if (out.length >= 4) {
      skipped.push(f.file_name);
      continue;
    }
    try {
      const { buf } = await graphBytes(`${mbox(f.account)}/drive/items/${encodeURIComponent(f.external_id)}/content`);
      if (!kindOf(buf)) {
        skipped.push(f.file_name);
        continue;
      }
      out.push({ name: f.file_name, source: 'file', data: `data:${f.mime};base64,${buf.toString('base64')}` });
    } catch {
      skipped.push(f.file_name);
    }
  }
  return { files: out, skipped };
}

// Runs once at start, in order with the other mail desk files (see mail.js).
export async function register() {
  // an attachment of a mail, streamed from OneDrive through ONE Desk (pictures and PDFs can open in the page; anything else downloads)
  S.get('/maildesk/threads/:ref/files/:file', async (req, res, next) => {
    try {
      const { t } = await threadFor(req, req.params.ref);
      const f = await one(
        'SELECT f.* FROM mail.message_files mf JOIN mail.inbound_emails i ON i.id=mf.inbound_id JOIN mail.stored_files f ON f.id=mf.file_id WHERE i.thread_id=? AND f.id=?',
        t.id,
        req.params.file,
      );
      if (!f) throw notFound();
      const { buf } = await graphBytes(`${mbox(f.account)}/drive/items/${encodeURIComponent(f.external_id)}/content`).catch(e => {
        throw e.status === 404 ? new HttpErr(404, 'GONE', 'This file is no longer in OneDrive') : e;
      });
      audit(req, 'view', 'mail_file', f.id, { thread: t.id });
      const inline = /^(application\/pdf|image\/(png|jpeg|gif|webp))$/.test(f.mime) && req.query.download !== '1';
      res
        .set({
          'Content-Type': inline ? f.mime : 'application/octet-stream',
          'Content-Length': buf.length,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${f.file_name.replace(/[^\w .()-]/g, '_')}"`,
          'Content-Security-Policy': "default-src 'none'; sandbox",
        })
        .send(buf);
    } catch (e) {
      next(e);
    }
  });
}
