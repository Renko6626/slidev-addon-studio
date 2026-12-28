import katex from 'katex'

export interface Formula {
  latex: string
  fontSize: number
  color: string
  align: 'left' | 'center' | 'right'
  displayMode: boolean
  opacity: number
}

export const FORMULA_DEFAULTS: Formula = {
  latex: 'E=mc^2', fontSize: 32, color: '', align: 'center', displayMode: true, opacity: 1,
}

/** Only KaTeX output may be inserted as HTML. Invalid source stays plain text. */
export function renderFormula(latex: string, displayMode: boolean) {
  try {
    const html = katex.renderToString(latex, { displayMode, throwOnError: true, trust: false, strict: false })
    return { html, error: '' }
  }
  catch (error) {
    return { html: '', error: error instanceof Error ? error.message : String(error) }
  }
}
