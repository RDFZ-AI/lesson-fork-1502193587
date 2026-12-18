import { spawn } from 'node:child_process'
import { canonMath } from '../lib/similarity'

/**
 * SymPy 等价判定（V4 §2.6 / C2）
 *
 * 原则：能符号判的别交给 LLM。返回 ok=false 表示"无法判定"，
 * 调用方必须降级给 LLM 做语义对齐，**不得**把 ok=false 当成"不等价"。
 */

export interface EquivResult {
  ok: boolean
  equivalent: boolean | null
  method: 'string' | 'sympy' | 'unavailable'
  detail?: string
}

const PY = `
import sys, json
try:
    import sympy as sp
    from sympy.parsing.latex import parse_latex
except Exception as e:
    print(json.dumps({"ok": False, "error": "sympy_unavailable: " + str(e)[:120]}))
    sys.exit(0)

data = json.load(sys.stdin)
a, b = data.get("a",""), data.get("b","")

def norm(s):
    s = s.strip().replace("$","").replace("\\\\left","").replace("\\\\right","")
    s = s.replace("\\\\,","").replace("\\\\;","").replace("\\\\!","")
    if "=" in s and s.count("=")==1:
        left, right = s.split("=")
        if len(left.strip())<=3:
            s = right
    return s

def parse(s):
    s = norm(s)
    try:
        return parse_latex(s, strict=False)
    except Exception:
        try:
            from sympy.parsing.sympy_parser import parse_expr, standard_transformations, implicit_multiplication_application
            t = standard_transformations + (implicit_multiplication_application,)
            return parse_expr(s, transformations=t, evaluate=True)
        except Exception:
            return None

ea, eb = parse(a), parse(b)
if ea is None or eb is None:
    print(json.dumps({"ok": False, "error": "parse_failed"}))
    sys.exit(0)

try:
    eq = bool(sp.simplify(ea - eb) == 0)
    if not eq:
        eq = bool(ea.equals(eb))
    print(json.dumps({"ok": True, "equivalent": eq}))
except Exception as e:
    print(json.dumps({"ok": False, "error": "eval_failed"}))
`

const cache = new Map<string, EquivResult>()

export function equivalentSyncGuess(a: string, b: string): boolean | null {
  const na = canonMath(a)
  const nb = canonMath(b)
  if (!na || !nb) return null
  return na === nb ? true : null
}

export async function equivalent(a: string, b: string, timeoutMs = 8000): Promise<EquivResult> {
  const quick = equivalentSyncGuess(a, b)
  if (quick === true) return { ok: true, equivalent: true, method: 'string' }

  const key = `${canonMath(a)}||${canonMath(b)}`
  const hit = cache.get(key)
  if (hit) return hit

  const result = await new Promise<EquivResult>((resolve) => {
    const child = spawn('python', ['-c', PY], { windowsHide: true })
    let out = ''
    let err = ''
    const timer = setTimeout(() => {
      child.kill()
      resolve({ ok: false, equivalent: null, method: 'unavailable', detail: 'timeout' })
    }, timeoutMs)

    child.stdout.on('data', (d) => (out += d.toString()))
    child.stderr.on('data', (d) => (err += d.toString()))
    child.on('error', () => {
      clearTimeout(timer)
      resolve({ ok: false, equivalent: null, method: 'unavailable', detail: 'python_missing' })
    })
    child.on('close', () => {
      clearTimeout(timer)
      try {
        const data = JSON.parse(out.trim() || '{}')
        if (data.ok) resolve({ ok: true, equivalent: Boolean(data.equivalent), method: 'sympy' })
        else resolve({ ok: false, equivalent: null, method: 'unavailable', detail: data.error ?? err.slice(0, 80) })
      } catch {
        resolve({ ok: false, equivalent: null, method: 'unavailable', detail: 'bad_output' })
      }
    })
    child.stdin.end(JSON.stringify({ a, b }))
  })

  if (result.ok) cache.set(key, result)
  return result
}

/** 首次批改/复做判题时的答案等价校验：字符串 → SymPy，失败才返回 null 交给 LLM */
export async function sameAnswer(student: string, standard: string): Promise<boolean | null> {
  if (!student || !standard) return null
  const r = await equivalent(student, standard)
  return r.ok ? r.equivalent : null
}
