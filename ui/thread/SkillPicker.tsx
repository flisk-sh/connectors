// @ts-nocheck
// A skill list in the model picker's layout, as a part of the message box. The message box is the search: the
// /word at the caret filters the list, anywhere in a long message and any number of times. Picking replaces only that
// word, and nothing runs until sent. The app passes the skills and loads them in onOpen.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Item } from '@astryxdesign/core/Item'
import { Text } from '@astryxdesign/core/Text'
import { BoltIcon, Squares2X2Icon } from '@heroicons/react/24/outline'

// A family is the first word of a name that at least three skills share.
function familiesOf(skills) {
  const count = new Map()
  for (const s of skills) count.set(s.name.split('-')[0], (count.get(s.name.split('-')[0]) ?? 0) + 1)
  const of = (s) => (count.get(s.name.split('-')[0]) >= 3 ? s.name.split('-')[0] : 'other')
  const list = [...new Set(skills.map(of))].sort((a, b) => (a === 'other') - (b === 'other') || a.localeCompare(b))
  return { of, list }
}

const Mark = ({ children }) => <span className="fl-mark" aria-hidden="true">{children}</span>
// The mouse must not take the focus from the message box.
const stay = (e) => e.preventDefault()

// The /word that ends at the caret, if the caret is in this message box.
function wordAtCaret(host) {
  const sel = window.getSelection()
  const node = sel?.anchorNode
  if (!sel?.isCollapsed || node?.nodeType !== 3 || !host?.querySelector('[contenteditable]')?.contains(node)) return null
  const hit = /(^|\s)\/([\w-]*)$/.exec(node.textContent.slice(0, sel.anchorOffset))
  return hit && { node, start: sel.anchorOffset - hit[2].length - 1, end: sel.anchorOffset, query: hit[2].toLowerCase() }
}
const keyOf = (w) => w && `${w.start}:${w.query}`

export function SkillMenu({ skills, failed = false, onOpen, value, forced = false, setForced = () => {}, emptyText = 'No skills.', children }) {
  const [rail, setRail] = useState('all')
  const [at, setAt] = useState(0)
  const [word, setWord] = useState(null)
  const [closed, setClosed] = useState(null)
  const host = useRef(null)
  const caret = useRef(null)
  const active = useRef(null)
  const query = word?.query ?? ''
  const wanted = forced || Boolean(word && keyOf(word) !== closed)

  useEffect(() => {
    const read = () => {
      setWord(wordAtCaret(host.current))
      const sel = window.getSelection()
      if (sel?.rangeCount && host.current?.querySelector('[contenteditable]')?.contains(sel.anchorNode)) caret.current = sel.getRangeAt(0).cloneRange()
    }
    // Escape holds only while its /word is there. Ordinary typing ends a list opened by the button, so Enter sends.
    const typed = () => {
      read()
      if (wordAtCaret(host.current)) return
      setClosed(null)
      setForced(false)
    }
    document.addEventListener('selectionchange', read)
    host.current?.addEventListener('input', typed)
    const box = host.current
    return () => { document.removeEventListener('selectionchange', read); box?.removeEventListener('input', typed) }
  }, [])
  // A sent or cleared box starts over: the next / opens the list again.
  useEffect(() => {
    if (value.trim()) return
    setClosed(null)
    setWord(null)
  }, [value])
  useEffect(() => {
    if (!wanted) return void setRail('all')
    onOpen?.()
  }, [wanted])
  const { of, list } = useMemo(() => familiesOf(skills ?? []), [skills])
  // A typed search looks through every family, names first, then descriptions.
  const shown = useMemo(() => {
    const all = [...(skills ?? [])].sort((a, b) => list.indexOf(of(a)) - list.indexOf(of(b)))
    if (!query) return rail === 'all' ? all : all.filter((s) => of(s) === rail)
    const rank = (s) => (s.name === query ? 0 : s.name.startsWith(query) ? 1 : s.name.includes(query) ? 2 : s.description.toLowerCase().includes(query) ? 3 : 4)
    return all.filter((s) => rank(s) < 4).sort((a, b) => rank(a) - rank(b))
  }, [skills, list, of, rail, query])
  // A /word that matches nothing is just text: the panel goes away and Enter sends.
  const isOpen = forced || (wanted && (shown.length > 0 || failed))
  useEffect(() => { setAt(0) }, [query, rail, isOpen])
  // Braces: scrollIntoView returns a promise in new browsers, and React would call it as a cleanup.
  useEffect(() => { active.current?.scrollIntoView({ block: 'nearest' }) }, [at])

  const close = () => { setForced(false); setClosed(keyOf(wordAtCaret(host.current))) }
  // insertText keeps the rest of the message, the caret and undo as the browser has them.
  const pick = (name) => {
    setForced(false)
    const box = host.current.querySelector('[contenteditable]')
    const now = wordAtCaret(host.current)
    box.focus()
    const sel = window.getSelection()
    if (now) sel.setBaseAndExtent(now.node, now.start, now.node, now.end)
    else if (caret.current && box.contains(caret.current.startContainer)) { sel.removeAllRanges(); sel.addRange(caret.current) }
    else { sel.selectAllChildren(box); sel.collapseToEnd() }
    const before = !now && /\S$/.test(sel.anchorNode?.textContent.slice(0, sel.anchorOffset) ?? '') ? ' ' : ''
    document.execCommand('insertText', false, `${before}/${name} `)
  }
  const keys = (e) => {
    // Keys that finish an input-method composition belong to the input method.
    if (!isOpen || e.nativeEvent.isComposing || e.keyCode === 229) return
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (step) setAt((i) => (i + step + shown.length) % (shown.length || 1))
    else if (e.key === 'Escape') close()
    else if (shown[at] && (e.key === 'Tab' || e.key === 'Enter' && !e.shiftKey && shown[at].name.includes(query))) pick(shown[at].name)
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  const railButton = (id, name, icon) => (
    <button key={id} type="button" aria-pressed={rail === id} title={name} onMouseDown={stay} onClick={() => setRail(id)}><Mark>{icon}</Mark><span className="fl-mp-rail-name">{name}</span></button>
  )

  return (
    <div className="fl-skills-host" ref={host} onKeyDownCapture={keys}>
      {isOpen && (
        <div className="fl-mp-split fl-skills">
          <div className="fl-mp-rail" role="group" aria-label="Skill families">
            {railButton('all', 'All', <Squares2X2Icon width="16" height="16" />)}
            {list.map((f) => railButton(f, f, <BoltIcon width="16" height="16" />))}
          </div>
          <div className="fl-skills-list" role="listbox" aria-label="Skills">
            {shown.map((s, i) => (
              <div key={s.name} ref={i === at ? active : undefined} role="option" aria-selected={i === at} onMouseDown={stay} onMouseMove={() => setAt(i)} onClick={() => pick(s.name)}>
                <Item density="compact" startContent={<Mark><BoltIcon width="16" height="16" /></Mark>} label={`/${s.name}`} description={<span className="fl-skill-desc">{s.description}</span>} endContent={s.source ? <Text type="supporting" color="secondary">{s.source}</Text> : undefined} />
              </div>
            ))}
            {!shown.length && <p className="fl-mp-meta" role={failed ? 'alert' : undefined}>{failed ? 'Could not load the skills. Close this list and open it again.' : skills == null ? 'Loading skills…' : query ? 'No skill matches.' : emptyText}</p>}
          </div>
        </div>
      )}
      {children}
    </div>
  )
}
