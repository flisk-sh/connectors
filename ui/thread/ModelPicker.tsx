// @ts-nocheck
// A model picker: an Astryx Popover with a rail of providers beside an inline CommandPalette (search, arrows, Enter,
// Escape). The app passes the rows and acts on the choice; nothing is fetched or saved here.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { CommandPalette, CommandPaletteInput } from '@astryxdesign/core/CommandPalette'
import { Popover } from '@astryxdesign/core/Popover'
import { ArrowTopRightOnSquareIcon, CheckIcon, ChevronDownIcon, ComputerDesktopIcon, CpuChipIcon, PlusIcon, Squares2X2Icon } from '@heroicons/react/24/outline'

// `logo` is {viewBox, d: [path], evenOdd?, line?}. Inline paths work where a CSP blocks images.
function Mark({ logo, kind }) {
  return (
    <span className={`fl-mark is-${kind}`} aria-hidden="true">
      {logo ? (
        <svg viewBox={logo.viewBox} width="16" height="16" className={logo.line ? 'is-line' : undefined} fillRule={logo.evenOdd ? 'evenodd' : undefined}>
          {logo.d.map((d, i) => <path key={i} d={d} />)}
        </svg>
      ) : <CpuChipIcon width="16" height="16" />}
      {kind === 'local' && <ComputerDesktopIcon width="10" height="10" className="fl-mark-badge" />}
    </span>
  )
}

// Every word of the query must appear in the row's `search` text, or in its name and groups.
const searchRows = (rows, query) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter((r) => words.every((w) => (r.search ?? `${r.label} ${r.providerName} ${r.group}`).toLowerCase().includes(w)))
}

export function ModelPicker({ rows, value, label = 'Model', notice = '', emptyNotice = 'No models.', logos = {}, onChoose, onOpen, onAddProvider, localNote }) {
  const [isOpen, setOpen] = useState(false)
  const [rail, setRail] = useState('all')
  const search = useRef(null)
  // The search field takes the focus, not the first provider in the rail.
  useEffect(() => {
    if (!isOpen) { setRail('all'); return }
    onOpen?.()
    const frame = requestAnimationFrame(() => search.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [isOpen])
  const current = rows.find((r) => r.id === value)
  const currentLabel = current?.label ?? label

  const source = useMemo(() => {
    const items = (list) => list.map((r) => ({ id: r.id, label: r.label, auxiliaryData: { group: r.group, row: r } }))
    const shown = rail === 'all' ? rows : rows.filter((r) => r.provider === rail)
    // A search always looks through every provider.
    return { bootstrap: () => items(shown), search: (q) => items(searchRows(q.trim() ? rows : shown, q)) }
  }, [rows, rail])

  const rails = [...new Map(rows.map((r) => [r.provider, r])).values()]
  const palette = (
    <CommandPalette
      isInline isOpen={isOpen} onOpenChange={setOpen} label="Models" width="100%" maxHeight="min(400px, calc(100vh - 96px))"
      className="fl-mp" searchSource={source} value={value} onValueChange={(id) => { const r = rows.find((x) => x.id === id); if (r) onChoose(r) }} emptySearchText="No model or company matches."
      emptyBootstrapText={notice || emptyNotice}
      input={<CommandPaletteInput ref={search} placeholder="Search models or companies" onChange={(e) => { if (e.target.value && rail !== 'all') setRail('all') }} />}
      renderItem={(item, isSelected) => {
        const r = item.auxiliaryData.row
        return (
          <span className={`fl-mp-row is-${r.kind}`}>
            <Mark logo={logos[r.company]} kind={r.kind} />
            <span className="fl-mp-name">{r.label}</span>
            {r.meta && <span className="fl-mp-meta">{r.meta}</span>}
            {r.kind === 'key' && <ArrowTopRightOnSquareIcon width="14" height="14" className="fl-mp-end" aria-label="opens in a new tab" />}
            {isSelected && <CheckIcon width="16" height="16" className="fl-mp-check" aria-label="current" />}
          </span>
        )
      }}
      footer={
        <div className="fl-mp-foot">
          {onAddProvider && <Button label="Add a provider" variant="ghost" size="sm" icon={<PlusIcon width="14" height="14" />} onClick={() => { setOpen(false); onAddProvider() }} />}
          {notice && rows.length > 0 && <span className="fl-mp-meta" role="status">{notice}</span>}
          {localNote && <Button label="About the login on this computer" variant="ghost" size="sm" tooltip={localNote} icon={<ComputerDesktopIcon width="14" height="14" />}>About my login</Button>}
        </div>
      }
    />
  )

  const pick = (id) => { setRail(id); search.current?.focus() }
  const railButton = (id, name, mark) => (
    <button key={id} type="button" aria-pressed={rail === id} title={name} onClick={() => pick(id)}>{mark}<span className="fl-mp-rail-name">{name}</span></button>
  )

  return (
    <Popover
      label="Choose model" placement="above" alignment="end" padding={0} hasCloseButton={false} isOpen={isOpen} onOpenChange={setOpen} hasAutoFocus={false}
      width="min(468px, calc(100vw - 24px))"
      content={!isOpen ? null : (
        <div className="fl-mp-split">
          <div className="fl-mp-rail" role="group" aria-label="Providers">
            {railButton('all', 'All', <span className="fl-mark"><Squares2X2Icon width="16" height="16" /></span>)}
            {rails.map((r) => railButton(r.provider, r.providerName, <Mark logo={logos[r.kind === 'local' ? r.company : r.providerCompany ?? r.provider]} kind={r.kind} />))}
          </div>
          {palette}
        </div>
      )}
    >
      <Button label={`Model: ${currentLabel}`} variant="ghost" size="sm" className="fl-mp-btn"
        icon={current ? <Mark logo={logos[current.company]} kind={current.kind} /> : undefined}
        endContent={<ChevronDownIcon width="12" height="12" />}>
        <span className="fl-mp-long">{currentLabel}</span><span className="fl-mp-short">{current?.shortLabel ?? currentLabel}</span>
      </Button>
    </Popover>
  )
}
