import { useLayoutEffect, useRef } from 'react'
import { Slider } from './controls'
import { stroke, thumbnail, type Ink, type LineStyle, type Layer } from './model'
import './line-options.css'

const styles: { id: LineStyle; label: string; dash?: string }[] = [
  { id: 'solid', label: '실선' },
  { id: 'dashed', label: '파선', dash: '7 6' },
  { id: 'dotted', label: '점선', dash: '0 6' },
]

export function hasOutline(kind: Layer['kind'], fill: boolean) {
  return kind === 'line' || kind === 'arrow' || (!fill && (kind === 'rect' || kind === 'ellipse'))
}

export function LineOptions({ ink, change }: { ink: Ink; change: (next: Partial<Ink>) => void }) {
  const preview = useRef<HTMLCanvasElement>(null)
  const { lineStyle = 'solid', dashGap = 12, size, color, opacity } = ink
  useLayoutEffect(() => {
    // Keep the preview in sync with the exported image, including round caps on wide lines.
    const length = Math.max(280, size * 18)
    const sample = stroke(
      'line',
      [
        [0, 0, 0.5],
        [length, 0, 0.5],
      ],
      {
        size,
        color,
        opacity,
        lineStyle,
        dashGap,
        fill: false,
        pressure: false,
      },
    )
    thumbnail(preview.current!, sample)
  }, [lineStyle, dashGap, size, color, opacity])
  return (
    <>
      <div className="line-options" role="group" aria-label="선 스타일">
        <div className="row">
          <strong>선 스타일</strong>
          <canvas
            width={280}
            height={36}
            ref={preview}
            aria-label="선 미리보기"
            style={previewBackground(color)}
          />
        </div>
        <div className="line-choices">
          {styles.map(({ id, label, dash }) => (
            <button
              key={id}
              type="button"
              aria-pressed={lineStyle === id}
              onClick={() => {
                if (lineStyle !== id) change({ lineStyle: id })
              }}
            >
              <svg width="40" height="10" viewBox="0 0 40 10" aria-hidden="true">
                <path
                  d="M2 5H38"
                  stroke="currentColor"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeDasharray={dash}
                />
              </svg>
              {label}
            </button>
          ))}
        </div>
      </div>
      {lineStyle !== 'solid' && (
        <Slider
          label="점선 간격"
          value={dashGap}
          min={1}
          max={100}
          unit=" px"
          onChange={(dashGap) => change({ dashGap })}
        />
      )}
    </>
  )
}

export function previewBackground(color: string) {
  const lightness = [1, 3, 5].reduce((sum, i) => sum + parseInt(color.slice(i, i + 2), 16), 0)
  return lightness < 180 ? { background: '#abaebe' } : undefined
}
