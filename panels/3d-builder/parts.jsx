// The panel's pieces under the viewer: the version list, the prompt box, the progress of a job and the notices for a
// missing toolchain.
import { useEffect, useState } from 'react';
import { useT } from 'stellar';
import { Button, Icon, IconButton, Menu } from 'stellar/ui';

/** Version selection lives in the header; native menu positioning, focus and dismissal stay Stellar's. */
export function Versions({ meta, thumbs, viewing, comparing, onView, onCompare, onRestore, onBlender, onSource, onDelete }) {
  const t = useT();
  const versions = [...meta.versions].reverse();
  const items = [
    { heading: t('versions') },
    ...versions.map((v) => ({
      label: `v${v.n}`,
      chevron: false,
      description: `${v.part ? `${v.part}: ` : ''}${v.prompt || meta.prompt || ''}`,
      badge: v.n === meta.current ? t('current') : undefined,
      selected: v.n === viewing,
      leading: <span className="inline-flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
        {thumbs[v.n] ? <img src={thumbs[v.n]} alt="" className="size-full object-cover" /> : <Icon name="Cube" size={18} />}
      </span>,
      onClick: () => onView(v.n),
      trailing: <Menu items={[
        ...(v.n !== viewing ? [{ label: t('compare', { n: v.n }), icon: 'GitCompare', onClick: () => onCompare(v.n) }] : []),
        ...(v.n !== meta.current ? [{ label: t('makeCurrent'), icon: 'History', onClick: () => onRestore(v.n) }] : []),
        ...(meta.kind === 'sand3d' && onSource ? [{ label: t('sourceChanges'), icon: 'FileDiff', onClick: () => onSource(v.n) }] : []),
        { label: t('openBlender'), icon: 'ExternalLink', onClick: () => onBlender(v.n) },
        ...(onDelete ? [{ separator: true }, { label: t('deleteVersion'), icon: 'Trash2', destructive: true, onClick: () => onDelete(v.n) }] : []),
      ]} trigger={({ toggle }) => <IconButton size="sm" icon="EllipsisHorizontal" title={t('more')} onClick={toggle} />} />,
    })),
  ];
  const selected = viewing ?? meta.current;
  return (
    <Menu items={items} align="right" className="w-[300px] max-w-[calc(100vw-24px)]" trigger={({ toggle, open }) => (
      <Button size="sm" aria-haspopup="menu" aria-expanded={open} aria-label={t('versions')} onClick={toggle}>
        <span className="tabular-nums">v{selected}{comparing != null ? ` / v${comparing}` : ''}</span>
        {selected === meta.current && <span className="text-muted-foreground">· {t('current')}</span>}
        <Icon name="ChevronDown" size={12} />
      </Button>
    )} />
  );
}

/** A running job: the step, what it is doing now, how long it runs; or its failure. */
export function JobBar({ job, onStop }) {
  const t = useT();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.round((now - job.startedAt) / 1000));
  const step = t(`step.${job.step}`);
  return (
    <div className="flex shrink-0 flex-col gap-1.5 rounded-lg bg-card px-2.5 py-2 text-[12px]">
      <div className="flex items-center gap-2">
        <Icon name="LoaderCircle" size={13} className="shrink-0 animate-spin text-muted-foreground" />
        <span className="font-medium">{step}{job.step === 'fix' && job.detail ? ` (${job.detail})` : ''}</span>
        <span className="ml-auto tabular-nums text-muted-foreground">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
        <IconButton size="sm" icon="Stop" title={t('stop')} onClick={onStop} />
      </div>
      {job.detail && job.step !== 'fix' && <div className="truncate font-mono text-[11px] text-muted-foreground">{job.detail}</div>}
      <div className="h-1 overflow-hidden rounded-full bg-border">
        <div className="h-full w-1/3 animate-pulse rounded-full bg-primary" />
      </div>
    </div>
  );
}
