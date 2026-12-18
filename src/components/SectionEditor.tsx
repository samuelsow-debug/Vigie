import { useId, useState } from 'react';
import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useT } from '../i18n';
import { defaultSections, type Section } from '../sections';
import { usePersist } from '../store';
import { Icon, ModalLayer, NavIcon } from '../ui';
import './sections.css';

export function SectionSettingsIcon() {
  return <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor"
    strokeWidth="1.6" strokeLinecap="round" aria-hidden>
    <path d="M3 6h3m4 0h7M3 14h7m4 0h3" /><circle cx="8" cy="6" r="2" /><circle cx="12" cy="14" r="2" />
  </svg>;
}

function SectionRow({ id, index, shown, move, toggle }: {
  id: Section; index: number; shown: boolean; move: (from: number, to: number) => void; toggle: () => void;
}) {
  const t = useT();
  const { setNodeRef, setActivatorNodeRef, listeners, transform, transition, isDragging } = useSortable({ id });
  const Glyph = NavIcon[id];
  const x = t(`nav.${id}`);
  return (
    <li ref={setNodeRef} className={`section-row${shown ? '' : ' hidden-section'}${isDragging ? ' moving' : ''}`}
      style={{ transform: CSS.Translate.toString(transform), transition }}>
      {/* Only the grip captures touch gestures. Arrows provide the same action by keyboard or tap. */}
      <span className="section-grip" ref={setActivatorNodeRef} {...listeners} data-no-tip aria-hidden><Icon.grip /></span>
      <span className="section-name"><Glyph />{x}</span>
      {([-1, 1] as const).map(step => {
        const to = index + step;
        const label = step < 0 ? t('side.up', { x }) : t('side.down', { x });
        return <button key={step} type="button" className={step < 0 ? 'move-up' : 'move-down'}
          aria-label={label} title={label} disabled={to < 0 || to >= defaultSections.length}
          onClick={() => move(index, to)}><Icon.chevron /></button>;
      })}
      <label className="section-check">
        <input type="checkbox" checked={shown} onChange={toggle} aria-label={t('side.show', { x })} />
      </label>
    </li>
  );
}

export function SectionEditor({ onClose }: { onClose: () => void }) {
  const t = useT();
  const title = useId();
  const patch = usePersist(s => s.patchPrefs);
  const [order, setOrder] = useState(() => usePersist.getState().prefs.sectionOrder);
  const [hidden, setHidden] = useState(() => usePersist.getState().prefs.hiddenSections);
  const [message, setMessage] = useState('');
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const move = (from: number, to: number) => {
    if (from === to || !order[from] || !order[to]) return;
    setOrder(arrayMove(order, from, to));
    setMessage(t('side.position', { x: t(`nav.${order[from]}`), n: to + 1, total: order.length }));
  };
  const toggle = (id: Section) => setHidden(ids => ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id]);
  const save = () => {
    patch({ sectionOrder: order, hiddenSections: hidden });
    onClose();
  };
  return (
    <ModalLayer labelledBy={title} onClose={onClose}>
      <div className="section-editor">
        <header>
          <h2 id={title} tabIndex={-1} data-initial-focus>{t('side.customize')}</h2>
          <span className="mono">{order.length - hidden.length}/{order.length}</span>
        </header>
        <div className="section-scroll">
          <p>{t('side.instructions')}</p>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={({ active, over }) => {
            if (over) move(order.findIndex(id => id === active.id), order.findIndex(id => id === over.id));
          }}>
            <SortableContext items={order} strategy={verticalListSortingStrategy}>
              <ol>
                {order.map((id, index) => <SectionRow key={id} id={id} index={index}
                  shown={!hidden.includes(id)} toggle={() => toggle(id)} move={move} />)}
              </ol>
            </SortableContext>
          </DndContext>
          <span className="sr" role="status">{message}</span>
        </div>
        <footer>
          <button className="btn btn-quiet" onClick={() => { setOrder(defaultSections); setHidden([]); setMessage(''); }}
            disabled={!hidden.length && order.every((id, i) => id === defaultSections[i])}>{t('side.reset')}</button>
          <button className="btn btn-quiet" onClick={onClose}>{t('side.cancel')}</button>
          <button className="btn section-save" onClick={save}>{t('side.save')}</button>
        </footer>
      </div>
    </ModalLayer>
  );
}
