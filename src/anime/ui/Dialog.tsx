import { useEffect, useId, useRef, type PointerEvent, type ReactNode, type Ref } from 'react';
import { X } from 'lucide-react';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../../shared/escapeStack';

export interface DialogProps {
  title: string;
  onClose(): void;
  children: ReactNode;
  open?: boolean;
  contentRef?: Ref<HTMLDivElement>;
  contentClassName?: string;
  dialogClassName?: string;
  escapePriority?: number;
}

/** 全站弹窗，接口与原 DesktopDialog 一致。焦点、背景禁用与归还焦点交给原生 <dialog>。 */
export function DesktopDialog({ title, onClose, children, open = true, contentRef, contentClassName = '', dialogClassName = '', escapePriority = ESCAPE_PRIORITY.DIALOG }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressed = useRef(false);
  const id = useId();
  useEscapeLayer(open, escapePriority, onClose);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
    return () => el.close();
  }, [open]);
  // 按下和抬起都在框外才算点背景；从框内拖选文字到外面不会误关
  const outside = (e: PointerEvent<HTMLDialogElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.target === e.currentTarget && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  return (
    <dialog
      ref={ref}
      className={`desktop-dialog ${dialogClassName}`}
      aria-labelledby={id}
      onCancel={e => { e.preventDefault(); onClose(); }}
      onPointerDown={e => { pressed.current = outside(e); }}
      onPointerUp={e => { if (pressed.current && outside(e)) onClose(); }}
    >
      <header>
        <h1 id={id}>{title}</h1>
        <button type="button" className="d-icon" aria-label="关闭" onClick={onClose}><X size={20} /></button>
      </header>
      <div ref={contentRef} className={`d-dialog-content ${contentClassName}`}>{children}</div>
    </dialog>
  );
}
