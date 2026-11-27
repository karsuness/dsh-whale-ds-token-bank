/**
 * dsh-whale-ds-token-bank 客户端插件
 *
 * 在侧边栏 `sidebar.panellist` 注册「鲸元」入口，打开 `main` 插槽里的鲸元银行页面。
 *
 * 页面主体是一张券面图片（assets/dsh-whale-ds-token-bank-note.webp），金额直接画在券面
 * 原本的编号框位置（红框），其余统计以票据风格排布在券面下方。
 *
 * 金额框在原图中的位置（百分比，基于 2750×1525 原图实测）：
 *   left 56.84%  top 59.21%  width 20.18%  height 7.80%
 */
window.__ModuleLoader__.load({
  id: 'dsh-whale-ds-token-bank',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    const PANEL_ID = 'dsh-whale-ds-token-bank'
    // 趋势图固定高度：柱状图与折线图必须一致，否则切换维度时整列重算缩放，页面会抖动
    const TREND_H = 110
    // 券面图片高宽比（2000×1092）
    const NOTE_RATIO = 1092 / 2000
    // 整列按设计宽度排版，再整体等比缩放到一屏
    const DESIGN_W = 760
    const API = 'api/dsh-whale-ds-token-bank/overview'
    const SIDE_LEFT_URL = 'api/dsh-whale-ds-token-bank/side-left?v=2'
    const SIDE_RIGHT_URL = 'api/dsh-whale-ds-token-bank/side-right?v=2'
    // 人像 640×736；左右空白小于这个宽度时不显示，避免挤成细条
    // 透明抠图人像，统一画布 640×857，底部对齐
    const SIDE_RATIO = 857 / 640
    const SIDE_MIN_W = 120
    const NOTE_URL = 'api/dsh-whale-ds-token-bank/note-art'

    // 金额框位置：与券面图片的编号框精确重合
    const AMOUNT_BOX = { left: '56.30%', top: '60.16%', width: '13.60%', height: '5.86%' }

    const C = {
      ink: '#1b3a5c',
      inkSoft: '#48688c',
      paper: '#f2e8d3',
      paperEdge: '#ddd0b0',
      line: '#c2d0dc',
      gold: '#b8892f',
      seal: '#a5322a',
      seaDeep: '#102c4a',
      sea: '#2f5d8f',
      mist: '#e3ebf1',
      noteInk: '#20406b',
    }

    const nf = new Intl.NumberFormat('zh-CN')
    const fmt = (n) => nf.format(Math.round(Number(n) || 0))
    function fmtJY(n) {
      const v = Number(n) || 0
      if (v >= 10000) return nf.format(Math.round(v))
      if (v >= 100) return v.toFixed(1)
      return v.toFixed(2)
    }
    function short(n) {
      const v = Number(n) || 0
      if (v >= 1e8) return (v / 1e8).toFixed(2) + ' 亿'
      if (v >= 1e4) return (v / 1e4).toFixed(2) + ' 万'
      return fmt(v)
    }
    const dayOf = (row) => String(row.day instanceof Date ? row.day.toISOString() : row.day).slice(0, 10)

    const S = {
      // main 插槽的 .mainPanel 是 flex 容器，不会把高度传给子元素；
      // 必须显式 height:100%，否则下方会露出宿主 --dsw-alias-bg-base 形成色差"阴影"。
      page: {
        height: '100%', width: '100%', minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column',
        overflow: 'hidden', background: 'transparent', boxSizing: 'border-box',
        padding: '0 clamp(20px, 4vw, 48px)', color: 'var(--dsw-alias-label-primary)',
      },
      // 内容区自然滚动：券面完整显示，绝不裁切
      scroller: {
        flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden',
        display: 'flex', flexDirection: 'column',
      },
      // macOS 顶部 48px 窗口条需要自己让开
      head: { paddingTop: 'calc(24px + var(--dsh-frame-top-clearance, 0px))' },
      wrap: {
        maxWidth: 1080, width: '100%', margin: '0 auto',
        display: 'flex', flexDirection: 'column', boxSizing: 'border-box',
      },

      // 券面：按宽度铺满，高度由图片自身比例决定；金额框相对图片定位
      noteWrap: {
        width: '100%', flex: '0 0 auto',
        display: 'flex', justifyContent: 'center',
      },
      noteFrame: {
        position: 'relative', lineHeight: 0, width: '100%',
        containerType: 'inline-size',
      },
      noteImg: { width: '100%', height: 'auto', display: 'block', userSelect: 'none' },
      amount: {
        position: 'absolute',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontFamily: 'ui-serif, "Songti SC", "Noto Serif SC", serif',
        fontWeight: 700,
        color: C.noteInk,
        fontVariantNumeric: 'tabular-nums',
        lineHeight: 1,
        whiteSpace: 'nowrap',
        pointerEvents: 'none',
      },

      // 券下信息
      strip: {
        display: 'grid', gap: 1, gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', flex: '0 0 auto',
        background: 'var(--dsw-alias-border-l3)', border: '1px solid var(--dsw-alias-border-l3)',
        borderRadius: 10, overflow: 'hidden',
      },
      cell: { background: 'var(--dsw-alias-card-fill)', padding: '13px 16px' },
      cellLabel: { fontSize: 11, letterSpacing: 2, color: 'var(--dsw-alias-label-tertiary)' },
      cellValue: { fontSize: 19, fontWeight: 700, marginTop: 5, color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums' },

      card: {
        background: 'var(--dsw-alias-card-fill)', border: '1px solid var(--dsw-alias-border-l3)', borderRadius: 12,
        padding: '12px 16px', flex: '0 1 auto', minHeight: 0, overflow: 'hidden',
      },
      cardHead: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, marginBottom: 6, flexWrap: 'wrap', flex: '0 0 auto' },
      cardTitle: { fontSize: 15, fontWeight: 700, letterSpacing: 2, margin: 0, color: 'var(--dsw-alias-label-primary)' },
      hint: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', letterSpacing: 1 },

      chart: { display: 'flex', alignItems: 'stretch', gap: 6, height: TREND_H, paddingTop: 2, boxSizing: 'border-box' },
      // 每列必须是「可解析高度」的 flex 容器，柱子的百分比高度才有参照
      barCol: { flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center', minWidth: 0, minHeight: 0 },
      barTrack: { flex: 1, width: '100%', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', minHeight: 0 },
      bar: { width: '100%', maxWidth: 30, borderRadius: '3px 3px 0 0', background: 'var(--dsw-alias-state-business-primary)', minHeight: 2 },
      barLabel: { fontSize: 9, color: 'var(--dsw-alias-label-tertiary)', fontFamily: 'ui-monospace, monospace', paddingTop: 4, lineHeight: '12px' },

      row: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 12, alignItems: 'center', padding: '5px 0', borderBottom: '1px solid var(--dsw-alias-border-l1)' },
      track: { height: 6, background: 'var(--dsw-alias-bg-layer-2)', borderRadius: 3, overflow: 'hidden', marginTop: 6 },
      fill: { height: '100%', background: 'var(--dsw-alias-state-business-primary)', borderRadius: 3 },

      table: { width: '100%', borderCollapse: 'collapse', fontSize: 12.5 },
      th: { textAlign: 'left', whiteSpace: 'nowrap', padding: '4px 8px', fontSize: 10.5, letterSpacing: 1.5, color: 'var(--dsw-alias-label-tertiary)', borderBottom: '1px solid var(--dsw-alias-border-l2)', fontWeight: 600 },
      td: { padding: '3px 8px', borderBottom: '1px solid var(--dsw-alias-border-l1)', fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-primary)' },
      mono: { fontFamily: 'ui-monospace, monospace', fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)' },

      state: { padding: '44px 20px', textAlign: 'center', color: 'var(--dsw-alias-label-tertiary)', fontSize: 13, letterSpacing: 1 },
      errorBox: { padding: 16, borderRadius: 10, background: '#fbe9e7', border: `1px solid ${C.seal}`, color: C.seal, fontSize: 13 },
      badge: { fontSize: 11, letterSpacing: 1, padding: '4px 9px', borderRadius: 999, border: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-secondary)', fontFamily: 'ui-monospace, monospace' },
    }

    function PanelGlyph(props) {
      const size = typeof props?.size === 'number' ? props.size : 18
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      }, [
        h('path', { key: 'b', d: 'M3.2 11.6c1.9-3.4 5.4-5.2 8.7-4.2 2.4.8 3.9 2.6 4.5 4.6-1.9-.7-3.4-.5-4.8.3-1.9 1-4 .7-6-1.4z', fill: 'currentColor', fillOpacity: 0.16 }),
        h('path', { key: 't', d: 'M16.4 12c1.6-.9 3.2-.8 4.4 0-.7.7-1.4 1.1-2.3 1.2' }),
        h('circle', { key: 'e', cx: 8, cy: 10.4, r: 0.72, fill: 'currentColor', stroke: 'none' }),
        h('path', { key: 'w', d: 'M2.6 17.4c2.4-1.7 4.4-1.9 6.6-1 2.6 1 5 .8 7.8-1', opacity: 0.75 }),
      ])
    }

    function Cell({ label, value }) {
      return h('div', { style: S.cell }, [
        h('div', { key: 'l', style: S.cellLabel }, label),
        h('div', { key: 'v', style: S.cellValue }, value),
      ])
    }

    /** 分页控件：上一页 / 页码 / 下一页。 */
    function Pager({ page, pageCount, total, pageSize, onChange }) {
      const btn = (label, target, disabled) => h('button', {
        key: label, type: 'button',
        disabled,
        onClick: () => { if (!disabled) onChange(target) },
        style: {
          font: 'inherit', fontSize: 12, padding: '4px 12px', borderRadius: 6,
          border: '1px solid var(--dsw-alias-border-l2)', background: 'transparent',
          color: disabled ? 'var(--dsw-alias-label-dimmed)' : 'var(--dsw-alias-label-secondary)',
          cursor: disabled ? 'default' : 'pointer',
        },
      }, label)

      // 页码窗口：当前页两侧各 1 页
      const nums = []
      const from = Math.max(1, page - 1)
      const to = Math.min(pageCount, page + 1)
      for (let i = from; i <= to; i += 1) nums.push(i)

      return h('div', {
        style: {
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          gap: 12, marginTop: 8, flexWrap: 'wrap', flex: '0 0 auto',
        },
      }, [
        h('span', { key: 'info', style: { fontSize: 11.5, color: 'var(--dsw-alias-label-tertiary)' } },
          `共 ${nf.format(total)} 条 · 每页 ${pageSize} 条`),
        h('div', { key: 'ctl', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
          btn('上一页', page - 1, page <= 1),
          ...nums.map((n) => h('button', {
            key: `p${n}`, type: 'button', onClick: () => onChange(n),
            style: {
              font: 'inherit', fontSize: 12, minWidth: 28, padding: '4px 0', borderRadius: 6, cursor: 'pointer',
              border: '1px solid ' + (n === page ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-border-l2)'),
              background: n === page ? 'var(--dsw-alias-state-business-primary)' : 'transparent',
              color: n === page ? 'var(--dsw-alias-label-on-color)' : 'var(--dsw-alias-label-secondary)',
            },
          }, String(n))),
          btn('下一页', page + 1, page >= pageCount),
        ]),
      ])
    }

    /** 当天按小时的折线图：纯 SVG，缩放自适应。 */
    /**
     * 当天按小时的折线图。
     *
     * 用 ResizeObserver 取容器真实宽度作为 SVG 坐标宽度，避免
     * preserveAspectRatio="none" 拉伸文字造成的溢出与变形。
     */
    function HourLineChart({ hours }) {
      const wrapRef = React.useRef(null)
      const [w, setW] = React.useState(680)
      const [hh, setHh] = React.useState(130)
      const [hover, setHover] = React.useState(-1)

      React.useLayoutEffect(() => {
        const el = wrapRef.current
        if (el === null) return undefined
        const measure = () => {
          const r = el.getBoundingClientRect()
          if (r.width > 0) setW(Math.round(r.width))
          if (r.height > 60) setHh(Math.round(r.height))
        }
        measure()
        if (typeof ResizeObserver === 'undefined') return undefined
        const ro = new ResizeObserver((entries) => {
          const next = Math.round(entries[0].contentRect.width)
          const nh = Math.round(entries[0].contentRect.height)
          if (next > 0) setW(next)
          if (nh > 60) setHh(nh)
        })
        ro.observe(el)
        return () => ro.disconnect()
      }, [])

      const H = hh
      const PAD_L = 68, PAD_R = 10, PAD_T = 12, PAD_B = 20
      const innerW = Math.max(80, w - PAD_L - PAD_R)
      const innerH = Math.max(40, H - PAD_T - PAD_B)

      const vals = hours.map((x) => Number(x.totalTokens) || 0)
      const max = Math.max(1, ...vals)
      const n = Math.max(1, hours.length - 1)
      const stepX = innerW / n

      const points = vals.map((v, i) => [PAD_L + i * stepX, PAD_T + innerH - (v / max) * innerH])
      const line = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
      const area = `${PAD_L},${PAD_T + innerH} ${line} ${PAD_L + innerW},${PAD_T + innerH}`

      // 小数点后保留一位，避免 4925.08 万 这类宽标签
      const yTick = (t) => {
        const v = max * t
        if (v >= 1e8) return `${(v / 1e8).toFixed(1)}亿`
        if (v >= 1e4) return `${Math.round(v / 1e4)}万`
        return String(Math.round(v))
      }

      const gridLines = [0, 0.5, 1].map((t) => {
        const y = PAD_T + innerH - t * innerH
        return h('g', { key: `g${t}` }, [
          h('line', {
            key: 'l', x1: PAD_L, y1: y, x2: PAD_L + innerW, y2: y,
            stroke: 'var(--dsw-alias-border-l1)', strokeWidth: 1,
            strokeDasharray: t === 0 ? 'none' : '3 4',
          }),
          h('text', {
            key: 't', x: PAD_L - 8, y: y + 3.5, textAnchor: 'end',
            fontSize: 10, fill: 'var(--dsw-alias-label-tertiary)',
            fontFamily: 'ui-monospace, monospace',
          }, yTick(t)),
        ])
      })

      // X 轴：每 4 小时一个刻度，落在整点
      const xLabels = hours.map((x, i) => (i % 4 === 0
        ? h('text', {
          key: `x${i}`, x: PAD_L + i * stepX, y: H - 5, textAnchor: 'middle',
          fontSize: 10, fill: 'var(--dsw-alias-label-tertiary)',
          fontFamily: 'ui-monospace, monospace',
        }, `${x.hour}时`)
        : null)).filter(Boolean)

      const dots = points.map(([x, y], i) => (vals[i] > 0
        ? h('circle', { key: `d${i}`, cx: x, cy: y, r: 2.2, fill: 'var(--dsw-alias-state-business-primary)' })
        : null)).filter(Boolean)

      // 鼠标位置换算到 SVG 坐标（页面整体有缩放，按实际渲染宽度换算）
      const onMove = (e) => {
        const r = e.currentTarget.getBoundingClientRect()
        if (r.width <= 0) return
        const x = (e.clientX - r.left) / r.width * w
        const i = Math.round((x - PAD_L) / stepX)
        setHover(Math.max(0, Math.min(hours.length - 1, i)))
      }
      const hp = hover >= 0 ? points[hover] : null
      const hoverMarks = hp === null ? [] : [
        h('line', { key: 'hl', x1: hp[0], y1: PAD_T, x2: hp[0], y2: PAD_T + innerH, stroke: 'var(--dsw-alias-border-l4)', strokeWidth: 1, strokeDasharray: '3 3' }),
        h('circle', { key: 'hc', cx: hp[0], cy: hp[1], r: 4, fill: 'var(--dsw-alias-state-business-primary)', stroke: 'var(--dsw-alias-bg-base, #fff)', strokeWidth: 2 }),
      ]
      const hourTitle = (i) => `${hours[i].hour}:00 – ${String(Number(hours[i].hour) + 1).padStart(2, '0')}:00`

      return h('div', { ref: wrapRef, style: { width: '100%', height: TREND_H, overflow: 'visible', position: 'relative' } },
        h('svg', {
          viewBox: `0 0 ${w} ${H}`,
          width: w, height: H,
          style: { display: 'block', overflow: 'visible', position: 'absolute', inset: 0 },
          role: 'img', 'aria-label': '当天每小时 Token 用量折线图',
        }, [
          h('defs', { key: 'def' }, h('linearGradient', { id: 'wyArea', x1: 0, y1: 0, x2: 0, y2: 1 },
            [h('stop', { key: 's1', offset: '0%', stopColor: 'var(--dsw-alias-state-business-primary)', stopOpacity: 0.26 }),
              h('stop', { key: 's2', offset: '100%', stopColor: 'var(--dsw-alias-state-business-primary)', stopOpacity: 0.02 })])),
          ...gridLines,
          h('polygon', { key: 'area', points: area, fill: 'url(#wyArea)' }),
          h('polyline', {
            key: 'line', points: line, fill: 'none',
            stroke: 'var(--dsw-alias-state-business-primary)', strokeWidth: 2,
            strokeLinejoin: 'round', strokeLinecap: 'round',
          }),
          ...dots,
          ...xLabels,
          ...hoverMarks,
          // 透明覆盖层负责接收鼠标事件
          h('rect', {
            key: 'hit', x: PAD_L - stepX / 2, y: 0, width: innerW + stepX, height: H,
            fill: 'transparent', onMouseMove: onMove, onMouseLeave: () => setHover(-1),
          }),
        ]),
        hp === null ? null : h('div', {
          style: {
            ...TIP_STYLE,
            left: hp[0],
            ...(hp[1] < 52 ? { top: hp[1] + 10 } : { top: hp[1] - 10 }),
            transform: `translate(${edgeShift(hp[0] / w)}, ${hp[1] < 52 ? '0' : '-100%'})`,
          },
        }, TipBody({ title: hourTitle(hover), row: hours[hover] })),
      )
    }

    /** 时间维度切换按钮组。 */
    function RangeTabs({ value, onChange }) {
      const items = [['today', '当天'], ['week', '周'], ['month', '月'], ['year', '年']]
      return h('div', {
        style: { display: 'inline-flex', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 8, overflow: 'hidden' },
        role: 'tablist',
      }, items.map(([k, label]) => h('button', {
        key: k,
        type: 'button',
        role: 'tab',
        'aria-selected': value === k,
        onClick: () => onChange(k),
        style: {
          font: 'inherit', fontSize: 12, padding: '5px 14px', cursor: 'pointer', border: 0,
          background: value === k ? 'var(--dsw-alias-state-business-primary)' : 'transparent',
          color: value === k ? 'var(--dsw-alias-label-on-color)' : 'var(--dsw-alias-label-secondary)',
          letterSpacing: 1,
        },
      }, label)))
    }

    function Trend({ trend, range }) {
      if (range === 'today') {
        return h(HourLineChart, { hours: trend.length === 24 ? trend : Array.from({ length: 24 }, (_, i) => ({ hour: String(i).padStart(2, '0'), totalTokens: 0, whaleAmount: 0 })) })
      }
      return h(LegacyTrend, { daily: trend, range })
    }

    const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
    function localDayKey(d = new Date()) {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    }

    /** 悬停提示的标题：日期 YYYY-MM-DD → 11月27日 周五；月份 YYYY-MM → 2026年11月。 */
    function tipTitle(key) {
      const [y, m, d] = String(key).split('-').map(Number)
      if (d === undefined || Number.isNaN(d)) return `${y}年${m}月`
      const wd = WEEKDAYS[(new Date(y, m - 1, d).getDay() + 6) % 7]
      return `${m}月${d}日 ${wd}`
    }

    const TIP_STYLE = {
      position: 'absolute', zIndex: 3, pointerEvents: 'none', whiteSpace: 'nowrap',
      padding: '5px 9px', borderRadius: 6, fontSize: 11, lineHeight: '16px',
      background: 'var(--dsw-alias-tooltip-bg, rgb(44,44,46))', color: 'var(--dsw-alias-tooltip-label, #fff)',
      boxShadow: '0 2px 8px rgba(0,0,0,0.18)', fontVariantNumeric: 'tabular-nums',
    }
    /** 提示框内容：标题、Token、鲸元三行。 */
    function TipBody({ title, row }) {
      return [
        h('div', { key: 't', style: { fontWeight: 700 } }, title),
        h('div', { key: 'k', style: { opacity: 0.85 } }, `${fmt(row.totalTokens)} Token`),
        h('div', { key: 'j', style: { opacity: 0.85 } }, `${fmtJY(row.whaleAmount)} 鲸元 · ${fmt(row.records ?? 0)} 次`),
      ]
    }
    /** 靠近左右边缘时提示框向内对齐，避免被卡片裁掉。 */
    function edgeShift(ratio) {
      if (ratio < 0.12) return '0%'
      if (ratio > 0.88) return '-100%'
      return '-50%'
    }

    function LegacyTrend({ daily, range }) {
      const [hover, setHover] = React.useState(-1)
      if (daily.length === 0) return h('div', { style: S.state }, '暂无趋势数据')
      const max = Math.max(1, ...daily.map((r) => Number(r.totalTokens) || 0))
      const isWeek = range === 'week'
      const isYear = range === 'year'
      const curMonth = localDayKey().slice(0, 7)
      const n = daily.length

      return h('div', { style: S.chart, onMouseLeave: () => setHover(-1) }, daily.map((row, i) => {
        const total = Number(row.totalTokens) || 0
        const key = dayOf(row)
        // 周：周一~周日；月：日号（每 3 天标一次，避免拥挤）；年：1月~12月
        const label = isYear
          ? `${i + 1}月`
          : isWeek
            ? (WEEKDAYS[i] ?? key.slice(5))
            : (i % 3 === 0 || i === n - 1 ? String(i + 1) : '')
        // 高亮当前：周/月高亮今天，年高亮本月
        const isToday = isYear ? key === curMonth : key === localDayKey()
        const isHover = hover === i
        const pct = Math.max(2, (total / max) * 100)
        // 高柱子把提示放进柱内，矮柱子放在柱顶上方，避免盖住标题栏
        const tipPos = pct > 55
          ? { top: `calc(${100 - pct}% + 6px)` }
          : { bottom: `calc(${pct}% + 6px)` }
        return h('div', {
          key: i,
          style: { ...S.barCol, cursor: 'default' },
          onMouseEnter: () => setHover(i),
        }, [
          h('div', { key: 't', style: { ...S.barTrack, position: 'relative' } }, [
            h('div', {
              key: 'b',
              style: {
                ...S.bar,
                height: `${pct}%`,
                background: isToday || isHover ? 'var(--dsw-alias-state-business-primary)' : 'var(--dsw-alias-label-dimmed)',
                opacity: isHover && !isToday ? 0.75 : 1,
              },
            }),
            isHover ? h('div', {
              key: 'tip',
              style: { ...TIP_STYLE, ...tipPos, left: '50%', transform: `translateX(${edgeShift((i + 0.5) / n)})` },
            }, TipBody({ title: tipTitle(key), row })) : null,
          ]),
          h('div', {
            key: 'l',
            style: {
              ...S.barLabel,
              color: isToday || isHover ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-tertiary)',
              fontWeight: isToday || isHover ? 700 : 400,
            },
          }, label),
        ])
      }))
    }

    const MODEL_PAGE_SIZE = 3
    const MODEL_ROW_H = 26

    /** 模型构成：每页固定 3 行，不足补空行，卡片高度不随模型数量变化。 */
    function Models({ models, page }) {
      if (models.length === 0) return h('div', { style: { ...S.state, height: MODEL_PAGE_SIZE * MODEL_ROW_H, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' } }, '暂无模型数据')
      // 进度条按全部模型的最大值计算，翻页后比例保持可比
      const max = Math.max(1, ...models.map((m) => Number(m.totalTokens) || 0))
      const rows = models.slice((page - 1) * MODEL_PAGE_SIZE, page * MODEL_PAGE_SIZE)
      const rowStyle = {
        display: 'grid', gridTemplateColumns: 'minmax(0,36%) minmax(0,1fr) 190px', gap: 12,
        alignItems: 'center', height: MODEL_ROW_H, boxSizing: 'border-box',
        borderBottom: '1px solid var(--dsw-alias-border-l1)',
      }
      return h('div', null, Array.from({ length: MODEL_PAGE_SIZE }, (_, i) => {
        const m = rows[i]
        if (m === undefined) return h('div', { key: `e${i}`, style: { ...rowStyle, borderBottomColor: 'transparent' } })
        const total = Number(m.totalTokens) || 0
        return h('div', { key: m.model, style: rowStyle }, [
          h('div', { key: 'n', style: { ...S.mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: String(m.model) }, String(m.model)),
          h('div', { key: 't', style: { ...S.track, marginTop: 0 } },
            h('div', { style: { ...S.fill, width: `${Math.max(2, (total / max) * 100)}%` } })),
          h('div', { key: 'r', style: { display: 'flex', justifyContent: 'flex-end', alignItems: 'baseline', gap: 8, whiteSpace: 'nowrap', fontSize: 11.5 } }, [
            h('span', { key: 'j', style: { fontWeight: 700, color: C.seal } }, fmtJY(m.whaleAmount)),
            h('span', { key: 's', style: { color: 'var(--dsw-alias-label-tertiary)' } }, `${m.records} 次 · ${short(total)}`),
          ]),
        ])
      }))
    }

    function Records({ records, pageSize = 10 }) {
      if (records.length === 0) return h('div', { style: S.state }, '暂无记录')
      return h('table', { style: S.table }, [
        h('thead', { key: 'h' }, h('tr', null, [
          h('th', { key: 't', style: S.th }, '时间'),
          h('th', { key: 'm', style: S.th }, '模型'),
          h('th', { key: 'i', style: { ...S.th, textAlign: 'right' } }, '输入'),
          h('th', { key: 'o', style: { ...S.th, textAlign: 'right' } }, '输出'),
          h('th', { key: 'j', style: { ...S.th, textAlign: 'right' } }, '金额'),
        ])),
        h('tbody', { key: 'b' }, records.map((r, i) => {
          const at = r.timestamp instanceof Date ? r.timestamp : new Date(r.timestamp)
          const ok = !Number.isNaN(at.getTime())
          const stamp = ok
            ? `${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')} ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`
            : String(r.timestamp)
          return h('tr', { key: i }, [
            h('td', { key: 't', style: { ...S.td, ...S.mono, whiteSpace: 'nowrap' } }, stamp),
            h('td', { key: 'm', style: { ...S.td, ...S.mono, maxWidth: 0, width: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: String(r.model ?? '') }, String(r.model ?? '—')),
            h('td', { key: 'i', style: { ...S.td, textAlign: 'right' } }, fmt(r.inputTokens)),
            h('td', { key: 'o', style: { ...S.td, textAlign: 'right' } }, fmt(r.outputTokens)),
            h('td', { key: 'j', style: { ...S.td, textAlign: 'right', color: C.seal, fontWeight: 700 } }, fmtJY(r.whaleAmount)),
          ])
        }).concat(Array.from({ length: Math.max(0, pageSize - records.length) }, (_, i) => h('tr', { key: `e${i}` },
          h('td', { colSpan: 5, style: { ...S.td, borderBottomColor: 'transparent' } }, '\u00a0'))))),
      ])
    }

    function Section() {
      const [state, setState] = useState({ phase: 'loading' })
      const [updatedAt, setUpdatedAt] = useState(null)
      const [range, setRange] = useState('week')
      const [page, setPage] = useState(1)
      const [modelPage, setModelPage] = useState(1)
      const PAGE_SIZE = 10
      const pageRef = React.useRef(null)
      const areaRef = React.useRef(null)
      const contentRef = React.useRef(null)
      const [fit, setFit] = useState({ scale: 1, h: 0, left: 0, top: 0, visL: 0, visW: 0, visH: 0 })
      const measureRef = React.useRef(() => {})

      // 测量内容自然高度与可视区，算出等比缩放比例
      React.useLayoutEffect(() => {
        const area = areaRef.current
        const content = contentRef.current
        if (area === null || content === null) return undefined
        const measure = () => {
          // 可视区域 = 自身与所有裁剪祖先、窗口的交集。宿主中间栏有 400px 最小宽度，
          // 窄窗口或右侧栏展开时 area 会比实际可见范围宽，只量 area 自己会被裁掉。
          const ar = area.getBoundingClientRect()
          let L = Math.max(ar.left, 0)
          let T = Math.max(ar.top, 0)
          let R = Math.min(ar.right, window.innerWidth)
          let B = Math.min(ar.bottom, window.innerHeight)
          for (let e = area.parentElement; e !== null && e !== document.body; e = e.parentElement) {
            const cs = getComputedStyle(e)
            if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
            const b = e.getBoundingClientRect()
            L = Math.max(L, b.left); T = Math.max(T, b.top); R = Math.min(R, b.right); B = Math.min(B, b.bottom)
          }
          // 右侧被祖先裁掉时，补一个与左侧页面内边距相同的边距，左右对称
          if (R < ar.right - 0.5 && pageRef.current !== null) {
            const pad = ar.left - pageRef.current.getBoundingClientRect().left
            R -= Math.max(0, pad)
          }
          const availW = R - L
          // 留 2px 安全边，避免缩放取整后底部边框被裁
          const availH = B - T - 2
          const node = contentRef.current
          if (node === null) return
          const naturalH = node.offsetHeight
          if (availH <= 0 || availW <= 0 || naturalH <= 0) return
          const scale = Math.min(availH / naturalH, availW / DESIGN_W)
          // 在可见区域内水平居中（坐标相对 area）
          const left = Math.round((L - ar.left) + (availW - DESIGN_W * scale) / 2)
          const top = Math.round(T - ar.top)
          const visL = Math.round(L - ar.left)
          const visW = Math.round(availW)
          const visH = Math.round(availH)
          setFit((prev) => (Math.abs(prev.scale - scale) < 0.002 && prev.h === naturalH && prev.left === left && prev.top === top
            && prev.visL === visL && prev.visW === visW && prev.visH === visH
            ? prev : { scale, h: naturalH, left, top, visL, visW, visH }))
        }
        measureRef.current = measure
        measure()
        if (typeof ResizeObserver === 'undefined') return undefined
        const ro = new ResizeObserver(measure)
        ro.observe(area)
        ro.observe(content)
        window.addEventListener('resize', measure)
        return () => { ro.disconnect(); window.removeEventListener('resize', measure) }
      }, [state.phase])

      const load = useCallback(async (r = range, p = page) => {
        try {
          const res = await fetch(`${API}?range=${r}&page=${p}&pageSize=${PAGE_SIZE}`, { headers: { accept: 'application/json' } })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const data = await res.json()
          if (data?.error) throw new Error(data.error)
          setState({ phase: 'ready', data })
          setUpdatedAt(new Date())
        } catch (error) {
          setState({ phase: 'error', message: error?.message ?? String(error) })
        }
      }, [range, page])

      useEffect(() => {
        let alive = true
        void load(range, page)
        const timer = setInterval(() => { if (alive) void load(range, page) }, 15000)
        return () => { alive = false; clearInterval(timer) }
      }, [load, range, page])

      if (state.phase === 'loading') return h('div', { style: S.page }, h('div', { style: S.state }, '正在读取鲸元账本…'))
      if (state.phase === 'error') {
        return h('div', { style: S.page }, h('div', { style: S.wrap },
          h('div', { style: S.errorBox }, [
            h('strong', { key: 't' }, '鲸元账本读取失败'),
            h('div', { key: 'm', style: { marginTop: 6 } }, String(state.message)),
            h('div', { key: 'h', style: { marginTop: 8, fontSize: 12, color: C.inkSoft } }, '对话里仍可调用 dsh-whale-ds-token-bank 工具查询。'),
            h('button', {
              key: 'r', type: 'button',
              onClick: () => { setState({ phase: 'loading' }); void load() },
              style: { marginTop: 12, padding: '6px 14px', borderRadius: 8, border: `1px solid ${C.seal}`, background: 'transparent', color: C.seal, cursor: 'pointer', font: 'inherit', fontSize: 12 },
            }, '重试'),
          ])))
      }

      const { status, summary, records, models, trend } = state.data
      const totalJY = Number(summary.whaleAmount) || 0
      const amountStr = fmtJY(totalJY)
      // 今日数据由后端单独返回，不依赖当前选中的趋势维度
      const today = state.data.today ?? null

      const card = (key, title, hint, body, extra = {}) => h('div', {
        key, style: { ...S.card, display: 'flex', flexDirection: 'column', ...extra },
      }, [
        h('div', { key: 'h', style: S.cardHead }, [
          h('h2', { key: 't', style: S.cardTitle }, title),
          hint,
        ]),
        body,
      ])

      // 宽屏两栏、窄屏单栏；两栏时整页不滚动，单栏时允许滚动
      const twoCol = false
      const colStyle = { display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0, minWidth: 0 }

      const noteBlock = h('div', { key: 'note', style: S.noteFrame }, [
        h('img', { key: 'img', src: NOTE_URL, alt: '鲸元券', style: S.noteImg, draggable: false, onLoad: () => measureRef.current() }),
        h('div', {
          key: 'amount',
          style: {
            ...S.amount, ...AMOUNT_BOX,
            fontSize: `min(2.9cqw, ${(13.6 * 1.55 / Math.max(1, amountStr.length)).toFixed(2)}cqw)`,
          },
          title: `累计 ${fmt(totalJY)}`,
        }, h('span', { style: { whiteSpace: 'nowrap' } }, amountStr)),
      ])

      const stripBlock = h('div', { key: 'strip', style: S.strip }, [
        h(Cell, { key: 'a', label: '累计 Token', value: short(summary.totalTokens) }),
        h(Cell, { key: 'b', label: '输入 Token', value: short(summary.inputTokens) }),
        h(Cell, { key: 'c', label: '输出 Token', value: short(summary.outputTokens) }),
        h(Cell, { key: 'd', label: '记账笔数', value: fmt(summary.recordCount) }),
      ])

      const dataRange = state.data.range ?? range
      const trendBlock = card('trend',
        dataRange === 'today' ? '当天消耗（按小时）' : dataRange === 'month' ? '本月消耗' : dataRange === 'year' ? '本年消耗' : '本周消耗',
        h(RangeTabs, { key: 'r', value: range, onChange: setRange }),
        h(Trend, { key: 'c', trend, range: dataRange }), twoCol ? { flex: '1 1 auto', minHeight: 0 } : {})

      const modelPageCount = Math.max(1, Math.ceil(models.length / MODEL_PAGE_SIZE))
      const curModelPage = Math.min(modelPage, modelPageCount)
      const modelsBlock = h('div', { key: 'models', style: { ...S.card, display: 'flex', flexDirection: 'column', flex: '0 0 auto' } }, [
        h('div', { key: 'h', style: S.cardHead }, [
          h('h2', { key: 't', style: S.cardTitle }, '模型构成'),
          h('span', { key: 's', style: S.hint }, `按累计 Token 排序 · 第 ${curModelPage} / ${modelPageCount} 页`),
        ]),
        h(Models, { key: 'm', models, page: curModelPage }),
        // 分页条始终占位，单页时禁用，保证卡片高度固定
        h(Pager, { key: 'p', page: curModelPage, pageCount: modelPageCount, total: models.length, pageSize: MODEL_PAGE_SIZE, onChange: setModelPage }),
      ])

      const pager = h(Pager, {
        key: 'p', page: records.page, pageCount: records.pageCount,
        total: records.total, pageSize: records.pageSize, onChange: setPage,
      })

      const recordsBlock = h('div', {
        key: 'records',
        style: { ...S.card, display: 'flex', flexDirection: 'column', ...(twoCol ? { flex: '1 1 auto', minHeight: 0 } : {}) },
      }, [
        h('div', { key: 'h', style: S.cardHead }, [
          h('h2', { key: 't', style: S.cardTitle }, '记账明细'),
          h('span', { key: 's', style: S.hint }, `第 ${records.page} / ${records.pageCount} 页`),
        ]),
        h('div', { key: 'body', style: { flex: 1, minHeight: 0, overflowY: 'auto' } },
          h(Records, { records: records.records, pageSize: PAGE_SIZE })),
        pager,
      ])

      const bar = h('div', { key: 'bar', style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'nowrap', overflow: 'hidden', flex: '0 0 auto', padding: '12px 0 10px' } }, [
        h('span', { key: 'a', style: S.badge }, status.captureMode === 'auto' ? '自动采集' : '手动记录'),
        h('span', { key: 'r', style: S.badge }, `${Math.round(status.rate.inputTokensPerJY / 1e4)}万 Token = 1 鲸元`),
        h('span', { key: 'c', style: S.badge },
          today === null ? '今日无消耗' : `今日 +${fmtJY(today.whaleAmount)}`),
        updatedAt === null ? null : h('span', { key: 'd', style: S.badge },
          `更新 ${String(updatedAt.getHours()).padStart(2, '0')}:${String(updatedAt.getMinutes()).padStart(2, '0')}`),
      ])

      const body = twoCol
        ? h('div', {
          key: 'grid',
          style: { flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 12, paddingBottom: 16 },
        }, [
          h('div', { key: 'l', style: colStyle }, [noteBlock, stripBlock, trendBlock]),
          h('div', { key: 'r', style: colStyle }, [modelsBlock, recordsBlock]),
        ])
        : h('div', { key: 'single', style: { ...colStyle, paddingBottom: 0 } },
          [noteBlock, stripBlock, trendBlock, modelsBlock, recordsBlock])

      // 两侧空白处的人像：宽度随空白变化，高度不超过可见区，垂直居中
      function sidePortraits() {
        const colW = DESIGN_W * fit.scale
        const gap = (fit.visW - colW) / 2
        if (!(gap >= SIDE_MIN_W) || fit.h === 0) return []
        const pad = Math.min(24, gap * 0.1)
        const w = Math.min(gap - pad * 2, (fit.visH - pad * 2) / SIDE_RATIO)
        const hgt = w * SIDE_RATIO
        // 半身像底部是截断边，贴着可视区底部摆放，不悬空
        const top = fit.top + fit.visH - hgt
        const box = (key, x, src, alt) => h('img', {
          key, src, alt, draggable: false,
          // 人像图是可选资源：文件缺失（仓库默认不附带）时直接隐藏，不留破图图标
          onError: (e) => { e.currentTarget.style.display = 'none' },
          style: {
            position: 'absolute', left: Math.round(x), top: Math.round(top),
            width: Math.round(w), height: Math.round(hgt), objectFit: 'contain', objectPosition: 'center bottom',
            userSelect: 'none', pointerEvents: 'none',
          },
        })
        const leftX = fit.visL + (gap - w) / 2
        const rightX = fit.visL + gap + colW + (gap - w) / 2
        return [
          box('side-l', leftX, SIDE_LEFT_URL, '左侧人像'),
          box('side-r', rightX, SIDE_RIGHT_URL, '右侧人像'),
        ]
      }

      return h('div', { ref: pageRef, style: S.page },
        // 可视区尺寸只由宿主决定：缩放层绝对定位，不参与可视区的宽度计算，
        // 否则「列宽 → 可视区宽 → 缩放比例 → 列宽」会互相放大，右侧被裁掉。
        h('div', { ref: areaRef, style: { flex: 1, minHeight: 0, width: '100%', position: 'relative', overflow: 'hidden' } },
          h('div', {
            key: 'scaler',
            style: {
              position: 'absolute', top: fit.top, left: fit.left,
              width: DESIGN_W * fit.scale, height: fit.h * fit.scale,
              overflow: 'hidden',
            },
          }, h('div', {
            ref: contentRef,
            style: {
              ...S.wrap, width: DESIGN_W, maxWidth: 'none', margin: 0,
              transform: `scale(${fit.scale})`, transformOrigin: 'top left',
            },
          }, [bar, body])), ...sidePortraits()))
    }

    class Boundary extends React.Component {
      constructor(props) { super(props); this.state = { error: null } }
      static getDerivedStateFromError(error) { return { error } }
      componentDidCatch(error, info) {
        try { console.error('[dsh-whale-ds-token-bank] panel crashed', error, info) } catch { /* ignore */ }
      }
      render() {
        if (this.state.error === null) return this.props.children ?? null
        return h('div', { style: S.page }, h('div', { style: S.errorBox }, [
          h('strong', { key: 't' }, '鲸元银行页面渲染失败'),
          h('div', { key: 'm', style: { marginTop: 6 } }, String(this.state.error?.message ?? this.state.error)),
        ]))
      }
    }

    const Container = (props) => h(Boundary, null, h(Section, props))

    function apply(ctx) {
      ctx.slots.inject('sidebar.panellist', () => {
        const off = ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_ID, order: 5, label: '鲸元银行',
        }, PanelGlyph)
        return typeof off === 'function' ? off : () => {}
      })
      ctx.slots.inject('main', () => {
        const off = ctx.slots.register({ name: 'main', key: PANEL_ID }, Container)
        return typeof off === 'function' ? off : () => {}
      })
    }

    return { inject: ['slots'], apply }
  },
})