/**
 * Client half of Session delete.
 *
 * The Session action menu opens one themed modal (the same dialog for the
 * ordinary and the forced decision): it names the Session, states what is
 * destroyed, keeps its buttons until the user acts, and reports Host refusals
 * inline. Only a Session the main view is showing navigates away on success.
 */

window.__ModuleLoader__.load({
  id: 'dsh-session-delete',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ENDPOINT = '/dsh-session-delete/delete'
    const ICON_KEY = 'session-delete.trash'

    const DICTIONARIES = {
      en: {
        'menu.delete': 'Delete session',
        'dialog.title': 'Delete session',
        'dialog.body': 'This permanently deletes the session and stops its tasks. We check other sessions before removing private attachment copies, temporary tool output and the session cache. Shared or unverified files and your workspace files are kept.',
        'partial': 'Session deleted. Some files could not be verified or removed and were kept.',
        'cleaned': 'Session deleted. Extra files removed: ',
        'shared': ' · Shared files kept: ',
        'dialog.untitled': 'Untitled session',
        'dialog.liveTitle': 'This session is running',
        'dialog.liveBody': 'Continuing stops its current work immediately. A page that still has it open cannot save anything further.',
        'dialog.cancel': 'Cancel',
        'dialog.confirm': 'Delete',
        'dialog.force': 'Force delete',
        'dialog.pending': 'Deleting…',
        'done': 'Session deleted',
        'alreadyGone': 'Session log was already gone; its archive entry is cleaned up.',
        'failed': 'The session could not be deleted. Try again.',
        'networkFailed': 'Could not reach the Host. Try again.',
        'removeFailed': 'The session was archived, but its files could not be removed (they may be in use). Retry after closing whatever holds them, or restart DSH.',
        'live': 'This session is still open in a running agent; try again.',
        'goneLive': 'Its log is already deleted, but the session is still open in a running agent. Close that conversation or restart DSH, and the row disappears.',
        'unknown': 'This session is no longer stored.',
        'notStored': 'This session was never written to disk. Archive it instead.',
        'authFailed': 'Not allowed to delete sessions here. Refresh the page and try again.',
      },
      zh: {
        'menu.delete': '删除会话',
        'dialog.title': '删除会话',
        'dialog.body': '会话将永久删除，运行中的任务会停止。核对其他会话后，一并清理本会话独占的附件副本、工具临时输出和会话缓存。共享文件、归属不明的文件及工作区原件会保留。',
        'partial': '会话已删除，部分文件无法确认归属或未能清理，已保留。',
        'cleaned': '会话已删除，另清理文件数：',
        'shared': '，保留共享文件数：',
        'dialog.untitled': '未命名会话',
        'dialog.liveTitle': '这个会话正在运行',
        'dialog.liveBody': '继续会立刻中断它当前的任务；仍打开它的页面之后将无法再保存内容。',
        'dialog.cancel': '取消',
        'dialog.confirm': '删除',
        'dialog.force': '强制删除',
        'dialog.pending': '正在删除…',
        'done': '会话已删除',
        'alreadyGone': '会话记录本来就不在了，已清理归档残留。',
        'failed': '删除会话失败，请重试。',
        'networkFailed': '无法连接到 Host，请重试。',
        'removeFailed': '会话已归档，但文件未能删除（可能正被占用）。请关闭占用它的程序或重启 DSH 后重试。',
        'live': '这个会话仍在运行，请重试。',
        'goneLive': '会话记录已经删掉了，但它仍被一个打开的会话占用。关掉那个对话或重启 DSH 后，这一行就会消失。',
        'unknown': '这个会话已经不在存储中。',
        'notStored': '这个会话从未写入磁盘，请改用归档。',
        'authFailed': '当前没有删除权限，请刷新页面后重试。',
      },
    }

    /** The dialog styles: DSH surfaces, borders, and type scale, prefixed. */
    const DIALOG_CSS = `
.sd-backdrop{position:fixed;inset:0;z-index:1200;pointer-events:auto;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(16,18,22,.42);animation:sd-fade .14s ease-out}
.sd-dialog{width:432px;max-width:100%;max-height:calc(100vh - 48px);overflow:auto;box-sizing:border-box;padding:22px 22px 18px;border-radius:16px;background:var(--dsw-alias-bg-layer-1,#fff);border:0.5px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));box-shadow:0 24px 64px rgba(0,0,0,.22),0 2px 8px rgba(0,0,0,.06);color:var(--dsw-alias-label-primary);font-family:inherit;animation:sd-pop .16s cubic-bezier(.2,.9,.3,1.1)}
.sd-head{display:flex;align-items:flex-start;gap:10px}
.sd-mark{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:9px;color:var(--dsw-alias-state-error-primary,#c0392b);background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 10%,transparent)}
.sd-title{margin:2px 0 0;font-size:16px;line-height:24px;font-weight:600;letter-spacing:.01em}
.sd-desc{margin:10px 0 0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.sd-session{margin-top:14px;display:flex;align-items:center;gap:8px;padding:9px 12px;border-radius:10px;background:var(--dsw-alias-bg-layer-2,rgba(0,0,0,.04));border:0.5px solid var(--dsw-alias-border-l1,rgba(0,0,0,.06));font-size:13px;line-height:20px;min-width:0}
.sd-session svg{flex:none;color:var(--dsw-alias-label-secondary)}
.sd-session-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sd-note{margin-top:12px;display:flex;gap:8px;padding:10px 12px;border-radius:10px;font-size:12.5px;line-height:19px;color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b26b00) 10%,transparent);border:0.5px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary,#b26b00) 32%,transparent)}
.sd-note svg{flex:none;margin-top:2px;color:var(--dsw-alias-state-warn-primary,#b26b00)}
.sd-note strong{display:block;font-weight:600;margin-bottom:2px}
.sd-error{margin-top:12px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary,#c0392b)}
.sd-detail{margin-top:4px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);font-family:ui-monospace,Consolas,monospace;word-break:break-word}
.sd-footer{margin-top:20px;display:flex;align-items:center;justify-content:flex-end;gap:8px}
.sd-status{margin-right:auto;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.sd-btn{height:36px;padding:0 15px;border-radius:10px;border:0.5px solid transparent;font:inherit;font-size:13px;font-weight:500;line-height:1;cursor:pointer;transition:background .12s ease,border-color .12s ease,color .12s ease}
.sd-btn:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:2px}
.sd-btn[disabled]{opacity:.5;cursor:default}
.sd-cancel{background:transparent;border-color:var(--dsw-alias-border-l2,rgba(0,0,0,.14));color:var(--dsw-alias-label-primary)}
.sd-cancel:hover:not([disabled]){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.1))}
.sd-danger{background:transparent;border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 45%,transparent);color:var(--dsw-alias-state-error-primary,#c0392b)}
.sd-danger:hover:not([disabled]){background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#c0392b) 9%,transparent)}
@keyframes sd-fade{from{opacity:0}to{opacity:1}}
@keyframes sd-pop{from{opacity:0;transform:translateY(6px) scale(.985)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.sd-backdrop,.sd-dialog{animation:none}}
`

    /** 16px outline glyphs matching the menu's action icons. */
    function TrashIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': true, focusable: 'false',
        style: { display: 'block' },
      }, h('path', {
        d: 'M5.5 2.5h5M2.5 4.5h11M4 4.5l.6 8.2a1 1 0 0 0 1 .8h4.8a1 1 0 0 0 1-.8l.6-8.2M6.5 7v4M9.5 7v4',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.2,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }

    function SessionLineIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true, focusable: 'false',
      }, h('path', {
        d: 'M3.5 2.5h9a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H7l-3 2.5V11.5h-.5a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1Z',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.1, strokeLinejoin: 'round',
      }))
    }

    function WarnIcon() {
      return h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true, focusable: 'false',
      }, h('path', {
        d: 'M8 2.2 14 13H2L8 2.2Zm0 3.6v3.4M8 11.4v.6',
        fill: 'none', stroke: 'currentColor', strokeWidth: 1.2,
        strokeLinecap: 'round', strokeLinejoin: 'round',
      }))
    }

    /** Localized reason for one Host refusal; a generic delete failure is the fallback. */
    function reasonOf(payload, status, t) {
      if (status === 401 || status === 403) return t('authFailed')
      switch (payload?.code) {
        case 'session-live': return t('live')
        case 'gone-live': return t('goneLive')
        case 'unknown-session': return t('unknown')
        case 'unmaterialized-session': return t('notStored')
        case 'remove-failed': return t('removeFailed')
        default: return t('failed')
      }
    }

    /** Read the Host answer without letting a malformed body mask the refusal. */
    async function readAnswer(response) {
      try {
        return await response.json()
      } catch {
        return undefined
      }
    }

    /** Whether the main conversation view currently shows this Session. */
    function isCurrentSession(ctx, sessionId) {
      try {
        const info = ctx.sessions?.retainInfo?.(sessionId)?.getSnapshot?.()
        return (info?.retainedBy?.mainView ?? 0) > 0
      } catch {
        return false
      }
    }

    /**
     * Leave a deleted Session's dead conversation for the New Session view.
     * Only an open view needs this; deleting a background row must not disturb
     * the conversation the user is reading.
     */
    function goToNewSession(ctx) {
      try {
        const uiWorkspace = ctx.get?.('uiWorkspace') ?? ctx.uiWorkspace
        uiWorkspace?.startSession?.()
      } catch {
        // Navigation is cosmetic here: the Session is already gone.
      }
    }

    /**
     * Wait until no client view retains this Session any more, so its Host
     * Agent is released before the delete request. A just-navigated view
     * releases a moment later.
     * @returns whether every reference was released within the budget.
     */
    async function waitForRelease(ctx, sessionId, timeoutMs) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 150))
        try {
          const info = ctx.sessions.retainInfo?.(sessionId)?.getSnapshot?.()
          if ((info?.referenceCount ?? 0) === 0) return true
        } catch {
          return false
        }
      }
      return false
    }

    /**
     * One pending confirmation. Module-local because the overlay is registered
     * once while the action menu opens it on any Session row.
     */
    let pending = null
    const listeners = new Set()
    const publish = (next) => { pending = next; for (const listener of listeners) listener() }
    const subscribe = (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } }
    const snapshot = () => pending

    return {
      inject: ['contextMenus', 'locale', 'slots', 'sessions'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('sessionDelete', DICTIONARIES), 'session-delete: locale')
        const t = ctx.locale.bind('sessionDelete')

        // The shared menu renders a keyed glyph; registering the key keeps the
        // new row aligned with the built-in actions.
        ctx.slots.inject('contextMenu.icon', function* () {
          yield ctx.slots.register({ name: 'contextMenu.icon', key: ICON_KEY }, TrashIcon)
        })

        /** The confirmation dialog; registered once, rendered only while a request exists. */
        function DeleteDialog() {
          const request = React.useSyncExternalStore(subscribe, snapshot, snapshot)
          const [busy, setBusy] = React.useState(false)
          const [phase, setPhase] = React.useState('confirm')
          const [error, setError] = React.useState(null)
          const [detail, setDetail] = React.useState(null)
          const cancelRef = React.useRef(null)
          const dialogRef = React.useRef(null)
          /** Set when the delete flow already navigated away from the target. */
          const navigatedRef = React.useRef(false)

          // A new request always starts from the ordinary decision.
          React.useEffect(() => {
            if (request !== null) {
              navigatedRef.current = false
              setPhase('confirm')
              setError(null)
              setDetail(null)
              setBusy(false)
            }
          }, [request])

          React.useEffect(() => {
            if (request === null) return undefined
            const onKeyDown = (event) => {
              if (event.key === 'Escape' && !busy) {
                event.preventDefault()
                event.stopPropagation()
                publish(null)
              }
            }
            window.addEventListener('keydown', onKeyDown, true)
            const previousOverflow = document.body.style.overflow
            document.body.style.overflow = 'hidden'
            const focusTimer = setTimeout(() => { cancelRef.current?.focus?.() }, 0)
            return () => {
              window.removeEventListener('keydown', onKeyDown, true)
              document.body.style.overflow = previousOverflow
              clearTimeout(focusTimer)
            }
          }, [request, busy])

          if (request === null) return null
          const live = phase === 'live'

          /** Keep Tab inside the dialog; the shell underneath is inert while it is open. */
          const trapTab = (event) => {
            if (event.key !== 'Tab' || dialogRef.current === null) return
            const focusable = dialogRef.current.querySelectorAll('button:not([disabled])')
            if (focusable.length === 0) return
            const first = focusable[0]
            const last = focusable[focusable.length - 1]
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault()
              last.focus()
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault()
              first.focus()
            }
          }

          const finish = (alreadyGone, cleanup) => {
            const wasCurrent = request.wasCurrent
            publish(null)
            let notice = alreadyGone ? t('alreadyGone') : t('done')
            if (cleanup) {
              const count = cleanup.attachment + cleanup.spill + cleanup.cache
              if (count || cleanup.shared) notice = t('cleaned') + count
              if (cleanup.shared) notice += t('shared') + cleanup.shared
              if (cleanup.incomplete) notice = t('partial')
            }
            ctx.contextMenus.notify(notice, true)
            if (wasCurrent && !alreadyGone && !navigatedRef.current) goToNewSession(ctx)
          }

          const attempt = async (force) => {
            setBusy(true)
            setError(null)
            setDetail(null)
            const post = async (useForce) => {
              const response = await fetch(ENDPOINT, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(useForce ? { sessionId: request.sessionId, force: true } : { sessionId: request.sessionId }),
                signal: AbortSignal.timeout(30_000),
              })
              return { response, payload: await readAnswer(response) }
            }
            try {
              let result = await post(force)
              if (!result.response.ok && !force && result.payload?.code === 'session-live' && request.wasCurrent) {
                // The conversation the user is leaving must be released before
                // the Host can delete it cleanly. Navigate away, wait for that
                // view to let go, then retry the ordinary (non-forced) delete.
                goToNewSession(ctx)
                navigatedRef.current = true
                if (await waitForRelease(ctx, request.sessionId, 4000)) {
                  await new Promise(resolve => setTimeout(resolve, 200))
                  result = await post(false)
                }
              }
              if (result.response.ok) {
                finish(result.payload?.alreadyGone === true, result.payload?.cleanup)
                return
              }
              if (!force && result.payload?.code === 'session-live') {
                // Same dialog, one stronger decision: no timeout, no second popup.
                setPhase('live')
                setBusy(false)
                return
              }
              setError(reasonOf(result.payload, result.response.status, t))
              // A generic failure or an unhandled server error carries its own
              // reason from the Host; show it so a stubborn case is diagnosable.
              setDetail(typeof result.payload?.message === 'string'
                && (result.payload.code === 'delete-failed' || result.payload.code === 'server-error' || result.payload.code === 'remove-failed')
                ? result.payload.message
                : null)
              setBusy(false)
            } catch {
              setError(t('networkFailed'))
              setBusy(false)
            }
          }

          return h('div', {
            className: 'sd-backdrop',
            onMouseDown: (event) => { if (event.target === event.currentTarget && !busy) publish(null) },
          }, h('div', {
            ref: dialogRef,
            className: 'sd-dialog',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': 'sd-dialog-title',
            'aria-describedby': 'sd-dialog-desc',
            onKeyDown: trapTab,
          },
          h('style', null, DIALOG_CSS),
          h('div', { className: 'sd-head' },
            h('span', { className: 'sd-mark' }, h(TrashIcon)),
            h('h2', { id: 'sd-dialog-title', className: 'sd-title' }, t('dialog.title')),
          ),
          h('p', { id: 'sd-dialog-desc', className: 'sd-desc' }, t('dialog.body')),
          h('div', { className: 'sd-session', title: request.title },
            h(SessionLineIcon),
            h('span', { className: 'sd-session-title' }, request.title || t('dialog.untitled')),
          ),
          live
            ? h('div', { className: 'sd-note', role: 'note' },
              h(WarnIcon),
              h('div', null,
                h('strong', null, t('dialog.liveTitle')),
                t('dialog.liveBody'),
              ))
            : null,
          error !== null ? h('div', { className: 'sd-error', role: 'alert' }, error) : null,
          detail !== null ? h('div', { className: 'sd-detail' }, detail) : null,
          h('div', { className: 'sd-footer' },
            h('span', { className: 'sd-status', role: 'status' }, busy ? t('dialog.pending') : ''),
            h('button', {
              ref: cancelRef, type: 'button', className: 'sd-btn sd-cancel',
              disabled: busy, onClick: () => { publish(null) },
            }, t('dialog.cancel')),
            h('button', {
              type: 'button', className: 'sd-btn sd-danger', disabled: busy,
              onClick: () => { void attempt(live) },
            }, live ? t('dialog.force') : t('dialog.confirm')),
          ),
          ))
        }

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay', id: 'session-delete-dialog', order: 1000,
        }, DeleteDialog))

        ctx.effect(() => ctx.contextMenus.register({
          id: 'session.delete',
          target: 'session',
          order: 700,
          resolve: (target) => [{
            id: 'delete-session',
            label: t('menu.delete'),
            icon: { key: ICON_KEY },
            danger: true,
            separatorBefore: true,
            afterContent: true,
            failureLabel: t('failed'),
            run: () => {
              publish({
                sessionId: target.sessionId,
                title: typeof target.displayTitle === 'string' ? target.displayTitle.trim() : '',
                wasCurrent: isCurrentSession(ctx, target.sessionId),
              })
            },
          }],
        }), 'session-delete: menu row')
      },
    }
  },
})
