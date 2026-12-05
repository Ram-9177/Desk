// Photos with a ticket or an update: Camera and Gallery buttons (plain file inputs, read when the form is sent), photos
// made small on the phone before they go, and the thumbnails of what is already on a ticket.
import { useState } from 'react';
import { MAX_FILES } from '../../public/shared.js';
import { Icon, fmt } from './desk.tsx';

// Photos go up as JPEG, at most 1920 px on the long side: a phone's 5–12 MB picture becomes a few hundred KB, and every
// browser and email app can show it. What this browser can't open (HEIC in Chrome, say) goes up as it is; the server turns it into JPEG.
export const shrinkPhoto = async (f: File): Promise<File> => {
  if (/^image\/(jpeg|png|gif)$/.test(f.type) && f.size <= 1.5e6) return f; // small and already in a format everyone shows
  const url = URL.createObjectURL(f),
    img = new Image();
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    return f;
  }
  const k = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight)),
    c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * k));
  c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(url);
  const blob = await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.85));
  return blob ? new File([blob], f.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' }) : f;
};
export interface UpFile {
  name: string;
  type: string;
  source?: string;
  data: string;
}
// every file chosen in these inputs, made small and read, ready to send with the form
export async function readFiles(inputs: Iterable<HTMLInputElement>): Promise<UpFile[]> {
  const out: UpFile[] = [];
  let total = 0;
  for (const inp of inputs)
    for (const f0 of inp.files || []) {
      const pic = /^image\//.test(f0.type) || /\.(heic|heif|avif|webp|bmp|tiff?)$/i.test(f0.name),
        f = pic ? await shrinkPhoto(f0) : f0;
      const heic = f === f0 && (/\.(heic|heif)$/i.test(f0.name) || /^image\/hei[cf]/.test(f0.type)),
        max = heic ? 12 : 5; // the server shrinks HEIC
      if (f.size > max * 1024 * 1024) throw new Error(`${f0.name} is too large (over ${max} MB)`);
      if ((total += f.size) > 28 * 1024 * 1024) throw new Error('These photos are too large together. Please attach fewer.');
      out.push({
        name: f.name,
        type: f.type || 'application/octet-stream',
        source: inp.dataset.source,
        data: await new Promise<string>(r => {
          const fr = new FileReader();
          fr.onload = () => r(fr.result as string);
          fr.readAsDataURL(f);
        }),
      });
    }
  if (out.length > MAX_FILES) throw new Error(`You can attach at most ${MAX_FILES} photos. Please remove ${out.length - MAX_FILES}.`);
  return out;
}
// how many are chosen, said under the buttons
export function useFileCount() {
  const [n, setN] = useState(0);
  const onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const form = e.target.form,
      cls = [...e.target.classList].find(c => c.startsWith('f-'));
    setN(form && cls ? [...form.querySelectorAll<HTMLInputElement>('.' + cls)].reduce((a, x) => a + (x.files?.length || 0), 0) : 0);
  };
  const line = !n ? '' : n > MAX_FILES ? `${n} photos chosen, only ${MAX_FILES} allowed. Please choose again.` : `${n} of ${MAX_FILES} photos attached`;
  return { n, onChange, line, bad: n > MAX_FILES };
}
// Camera and Gallery, as on every ticket form
export function FileButtons({ id }: { id: string }) {
  const c = useFileCount();
  return (
    <>
      <div className="files">
        <label className="btn">
          <Icon name="camera" size={22} />
          Camera
          <input hidden type="file" accept="image/*" capture="environment" multiple data-source="camera" className={'f-' + id} onChange={c.onChange} />
        </label>
        <label className="btn">
          <Icon name="image" size={22} />
          Gallery
          <input hidden type="file" accept="image/*,application/pdf" multiple data-source="gallery" className={'f-' + id} onChange={c.onChange} />
        </label>
      </div>
      <div className={'muted f-' + id + '-n' + (c.bad ? ' err' : '')} style={{ fontSize: 13 }}>
        {c.line}
      </div>
    </>
  );
}
export interface Att {
  storage_key: string;
  file_name: string;
  mime_type?: string;
  stamped_at?: string | null;
  event_id?: string;
}
// Photos show as pictures. Other files (PDF, or a picture type browsers can't show) are a named link; so is a picture
// that fails to load, never a broken image.
function Thumb({ f }: { f: Att }) {
  const [broken, setBroken] = useState(false);
  const href = `/api/files/${f.storage_key}`;
  if (!broken && /^image\/(jpeg|png|gif|webp)$/.test(f.mime_type || ''))
    return (
      <>
        <a href={href} target="_blank">
          <img src={href} alt={f.file_name} loading="lazy" onError={() => setBroken(true)} />
        </a>
        {f.stamped_at && (
          <div className="tstamp">
            <Icon name="camera" size={12} />
            {fmt(f.stamped_at)}
          </div>
        )}
      </>
    );
  return (
    <a className="fchip" href={href} target="_blank">
      <Icon name="file" size={14} /> {f.file_name}
    </a>
  );
}
export const Thumbs = ({ files }: { files?: Att[] }) =>
  files?.length ? (
    <div className="thumbs">
      {files.map(f => (
        <Thumb key={f.storage_key} f={f} />
      ))}
    </div>
  ) : null;
