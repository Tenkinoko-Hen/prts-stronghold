import { useEffect, useRef, useState } from 'react';
import { Download, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useResolvedLineupImage } from '../../desktop/lineupImageStore';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../../shared/escapeStack';
import { advanceMediaElementFallback } from '../../shared/prtsEndpoints';

const clamp = (z: number) => Math.max(0.4, Math.min(4, Math.round(z * 100) / 100));

/** 看大图：滚轮缩放、拖动平移、双击还原。 */
export function ImageLightboxModal({ initialUrl, initialTitle, onClose }: { initialUrl: string | null; initialTitle?: string; onClose(): void }) {
  const url = useResolvedLineupImage(initialUrl);
  const ref = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const title = initialTitle || '一图流';
  useEscapeLayer(Boolean(initialUrl), ESCAPE_PRIORITY.LIGHTBOX, onClose);
  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
    return () => el?.close();
  }, []);
  useEffect(() => {
    const el = stage.current;
    const onWheel = (e: WheelEvent) => { e.preventDefault(); setZoom(z => clamp(z * (e.deltaY < 0 ? 1.12 : 0.89))); };
    el?.addEventListener('wheel', onWheel, { passive: false });
    return () => el?.removeEventListener('wheel', onWheel);
  }, []);
  const save = async () => {
    if (!url) return;
    const { buildInfographicFilename, downloadPngBlob, exportDataUrlAsPngBlob } = await import('../../desktop/lineupInfographic');
    try {
      downloadPngBlob(await exportDataUrlAsPngBlob(url), buildInfographicFilename(title));
    } catch {
      const a = document.createElement('a');
      a.href = url;
      a.download = buildInfographicFilename(title);
      a.click();
    }
  };
  return (
    <dialog ref={ref} className="lightbox" aria-label={title} onCancel={e => { e.preventDefault(); onClose(); }}>
      <header>
        <h1>{title}</h1>
        <button type="button" aria-label="缩小" onClick={() => setZoom(z => clamp(z - 0.25))}><ZoomOut size={18} /></button>
        <output>{Math.round(zoom * 100)}%</output>
        <button type="button" aria-label="放大" onClick={() => setZoom(z => clamp(z + 0.25))}><ZoomIn size={18} /></button>
        {url && <button type="button" onClick={() => void save()}><Download size={18} />保存图片</button>}
        <button type="button" aria-label="关闭" onClick={onClose}><X size={20} /></button>
      </header>
      <div
        ref={stage}
        className="lightbox-stage"
        onDoubleClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}
        onPointerDown={e => { if (e.button === 0) { drag.current = { x: e.clientX - pan.x, y: e.clientY - pan.y }; e.currentTarget.setPointerCapture(e.pointerId); } }}
        onPointerMove={e => { if (drag.current) setPan({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y }); }}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
      >
        {url ? <img src={url} alt={title} draggable={false} referrerPolicy="no-referrer" style={{ transform: `translate(${pan.x}px,${pan.y}px) scale(${zoom})` }} onError={e => { advanceMediaElementFallback(e.currentTarget, initialUrl || url); }} /> : <p>正在读取图片…</p>}
      </div>
    </dialog>
  );
}
