/** «Проекты / Спринты» вверху раздела на телефоне (#5079, п. 9; #5507 п. 5) — один на оба экрана.
    flex 0 0 auto: у столбца с overflow: hidden иначе он сжимается в полоску, и нажать не на что. */
export function ProjectsSwitch({ value, onChange }: { value: 'projects' | 'sprints'; onChange: (v: 'projects' | 'sprints') => void }) {
  return (
    <div className="spr-seg" role="tablist" aria-label="Проекты или спринты" style={{ margin: '0 12px 8px', display: 'inline-flex', flex: '0 0 auto', alignSelf: 'flex-start', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
      {(['projects', 'sprints'] as const).map((k) => (
        <button key={k} type="button" role="tab" aria-selected={value === k} onClick={() => onChange(k)}
          style={{ padding: '7px 16px', minHeight: 44, border: 0, font: 'inherit', cursor: 'pointer', background: value === k ? 'var(--accent-soft)' : 'none', color: value === k ? 'var(--text)' : 'var(--text-dim)', fontWeight: value === k ? 600 : 400 }}>
          {k === 'projects' ? 'Проекты' : 'Спринты'}
        </button>
      ))}
    </div>
  );
}
