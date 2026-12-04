// End-to-end tests, part of test/e2e.mjs (run with npm test): photos.
import fs from 'node:fs';
import path from 'node:path';
import jpeg from 'jpeg-js';
import crypto from 'node:crypto';
import { APP, HEIC_FILE, PNG, T, UPLOADS, cameraJpeg, check, hides, jpgData, ok, q, sec, sleep, start, stop } from './core.mjs';
import { jpegClean } from '../../src/lib/images.js';
import { elecBody, raise } from './03-requestor.mjs';

export async function steps() {
  let r; // this part's own (it sets before it reads)
  sec('Photos in every format');
  await stop();
  await start(); // fresh hourly counters
  const heicData = 'data:;base64,' + fs.readFileSync(HEIC_FILE).toString('base64'); // Chrome gives a HEIC file no type at all
  const attOf = async tok => q('SELECT * FROM attachments WHERE ticket_id=(SELECT id FROM tickets WHERE tracking_token=?) ORDER BY created_at', tok);
  r = await raise('alpha', {
    ...elecBody('Heic', 'heic@example.com'),
    files: [{ name: 'IMG20261029145618.heic', type: '', source: 'gallery', data: heicData }],
  });
  const hAtt = r.status === 200 ? (await attOf(r.data.tracking_token))[0] : null;
  check(
    'a HEIC photo is stored as a JPEG picture',
    hAtt?.mime_type === 'image/jpeg' && hAtt.file_name === 'IMG20261029145618.jpg' && hAtt.storage_key.endsWith('.jpg'),
    JSON.stringify(hAtt || r.error),
  );
  const hf = await fetch(`${APP}/api/files/${hAtt?.storage_key}`),
    hb = Buffer.from(await hf.arrayBuffer());
  check(
    'it is served as image/jpeg, never sniffed',
    hf.headers.get('content-type') === 'image/jpeg' && hf.headers.get('x-content-type-options') === 'nosniff' && hb[0] === 0xff && hb[1] === 0xd8,
  );
  r = await raise('alpha', {
    ...elecBody('Mislabel', 'mislabel@example.com'),
    files: [{ name: 'shot.heic', type: 'image/heic', source: 'gallery', data: PNG }],
  });
  check(
    'the bytes decide the type: a PNG named .heic stays a PNG',
    r.status === 200 && (await attOf(r.data.tracking_token))[0]?.mime_type === 'image/png',
    r.error?.message,
  );
  r = await raise('alpha', {
    ...elecBody('Fake', 'fake@example.com'),
    files: [
      {
        name: 'x.png',
        type: 'image/png',
        source: 'gallery',
        data: 'data:image/png;base64,' + Buffer.from('<html><script>alert(1)</script></html>').toString('base64'),
      },
    ],
  });
  check('a web page dressed up as a picture is refused', r.status === 400, r.error?.message);
  const pUrl = `${APP}/api/files/${hAtt?.storage_key}`,
    mailsOf = (key, id) => q('SELECT html, text_body FROM notifications WHERE template_key=? AND ticket_id=? ORDER BY created_at DESC', key, id);
  const hMail = (await mailsOf('created', hAtt?.ticket_id))[0];
  check(
    "the requestor's email shows the photo (and links it in the text version)",
    !!hMail && hMail.html.includes(`<img src="${pUrl}"`) && hMail.text_body.includes(pUrl),
  );
  check(
    "the providers' new-ticket email shows the photo",
    (await mailsOf('new_ticket', hAtt?.ticket_id)).some(m => m.html.includes(`<img src="${pUrl}"`)),
  );
  await ok('provider adds a note with a photo', `/tickets/${hAtt?.ticket_id}/notes`, {
    token: T.pavan,
    method: 'POST',
    body: { body: 'Fixed, see the photo', files: [{ name: 'after.heic', type: '', source: 'camera', data: heicData }] },
  });
  const after = (await q("SELECT storage_key FROM attachments WHERE ticket_id=? AND file_name='after.jpg'", hAtt?.ticket_id))[0];
  check(
    "the update email shows the provider's photo under that update",
    !!after && (await mailsOf('note', hAtt?.ticket_id))[0]?.html.includes(`<img src="${APP}/api/files/${after.storage_key}"`),
  );
  // a camera photo is stored without the place it was taken and the phone's details; the picture itself is untouched
  r = await raise('alpha', {
    ...elecBody('Gps', 'gps@example.com'),
    files: [{ name: 'IMG_2041.jpg', type: 'image/jpeg', source: 'camera', data: jpgData(cameraJpeg()) }],
  });
  const gAtt = r.status === 200 ? (await attOf(r.data.tracking_token))[0] : null,
    gb = gAtt ? fs.readFileSync(path.join(UPLOADS, gAtt.storage_key)) : Buffer.alloc(0);
  check(
    'a camera JPEG on a ticket loses its GPS, phone make, Photoshop block, comment and motion clip; it keeps its orientation and its picture',
    !!gAtt &&
      !hides(gb) &&
      gAtt.size_bytes === gb.length &&
      gb.includes(Buffer.from([0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 6])) &&
      Buffer.compare(jpeg.decode(gb).data, jpeg.decode(cameraJpeg()).data) === 0,
    JSON.stringify(gAtt || r.error),
  );
  const plainJ = Buffer.from(jpeg.encode({ data: Buffer.alloc(8 * 8 * 4, 90), width: 8, height: 8 }, 80).data),
    brokenJ = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]), Buffer.alloc(20)]);
  check(
    'a JPEG with nothing hidden, a PNG and a brokenJ file come back exactly as they were; a photo the right way up keeps no Exif at all',
    jpegClean(plainJ) === plainJ &&
      jpegClean(Buffer.from(PNG.split(',')[1], 'base64')).equals(Buffer.from(PNG.split(',')[1], 'base64')) &&
      jpegClean(brokenJ) === brokenJ &&
      !jpegClean(cameraJpeg(1)).includes(Buffer.from('Exif', 'latin1')) &&
      jpegClean(jpegClean(cameraJpeg())).equals(jpegClean(cameraJpeg())),
  );
  // a HEIC photo stored before uploads were converted: turned into JPEG once, when the server starts
  const oldKey = crypto.randomBytes(18).toString('hex') + '.heic';
  fs.copyFileSync(HEIC_FILE, path.join(UPLOADS, oldKey));
  await q(
    "INSERT INTO attachments (id, tenant_id, ticket_id, uploaded_by_type, source, file_name, mime_type, size_bytes, storage_key, created_at) SELECT 'old-heic', tenant_id, id, 'requestor', 'gallery', 'IMG_OLD.heic', 'image/heic', 1, ?, created_at FROM tickets WHERE id=?",
    oldKey,
    hAtt?.ticket_id,
  );
  await stop();
  await start();
  let conv;
  for (let i = 0; i < 40 && conv?.mime_type !== 'image/jpeg'; i++) {
    await sleep(250);
    conv = (await q("SELECT * FROM attachments WHERE id='old-heic'"))[0];
  }
  check(
    'HEIC photos stored earlier become JPEG at start-up',
    conv?.mime_type === 'image/jpeg' &&
      conv.file_name === 'IMG_OLD.jpg' &&
      fs.existsSync(path.join(UPLOADS, conv.storage_key)) &&
      !fs.existsSync(path.join(UPLOADS, oldKey)),
    JSON.stringify(conv),
  );
}
