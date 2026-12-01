import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const WARN_COMPLEXITY = 25
const WARN_LINES = 120
const FAIL_COMPLEXITY = 35
const FAIL_LINES = 220
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TARGET_DIR = path.join(ROOT, 'src')

const FUNCTION_START =
  /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function|\()|^\s*(?:public\s+|private\s+|protected\s+)?(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\s*\{/

function walkTsFiles(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  const files = []

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...walkTsFiles(fullPath))
      continue
    }
    if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(fullPath)
    }
  }

  return files
}

function isCodeLine(line) {
  const trimmed = line.trim()
  return (
    trimmed.length > 0 && !trimmed.startsWith('//') && !trimmed.startsWith('*')
  )
}

function functionNameFromMatch(match) {
  return match[1] || match[2] || match[3] || '<anonymous>'
}

function extractFunctionBlocks(source) {
  const lines = source.split('\n')
  const blocks = []

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const match = line.match(FUNCTION_START)
    if (!match) {
      continue
    }

    let braceDepth = 0
    let started = false
    const bodyLines = []

    for (let cursor = index; cursor < lines.length; cursor += 1) {
      const current = lines[cursor]
      bodyLines.push(current)

      for (const char of current) {
        if (char === '{') {
          braceDepth += 1
          started = true
        } else if (char === '}') {
          braceDepth -= 1
        }
      }

      if (started && braceDepth === 0) {
        blocks.push({
          name: functionNameFromMatch(match),
          line: index + 1,
          body: bodyLines.join('\n')
        })
        index = cursor
        break
      }
    }
  }

  return blocks
}

function countComplexity(body) {
  const matches = body.match(
    /\b(if|else if|for|while|case|catch)\b|&&|\|\||\?[^:]+:/g
  )
  return 1 + (matches?.length ?? 0)
}

function countCodeLines(body) {
  return body.split('\n').filter(isCodeLine).length
}

function checkFile(filePath) {
  const source = fs.readFileSync(filePath, 'utf8')
  const relativePath = path.relative(ROOT, filePath)
  const violations = []
  const warnings = []

  for (const block of extractFunctionBlocks(source)) {
    const complexity = countComplexity(block.body)
    const lines = countCodeLines(block.body)

    if (complexity > FAIL_COMPLEXITY) {
      violations.push({
        file: relativePath,
        name: block.name,
        line: block.line,
        kind: 'complexity',
        value: complexity,
        limit: FAIL_COMPLEXITY
      })
    } else if (complexity > WARN_COMPLEXITY) {
      warnings.push({
        file: relativePath,
        name: block.name,
        line: block.line,
        kind: 'complexity',
        value: complexity,
        limit: WARN_COMPLEXITY
      })
    }

    if (lines > FAIL_LINES) {
      violations.push({
        file: relativePath,
        name: block.name,
        line: block.line,
        kind: 'lines',
        value: lines,
        limit: FAIL_LINES
      })
    } else if (lines > WARN_LINES) {
      warnings.push({
        file: relativePath,
        name: block.name,
        line: block.line,
        kind: 'lines',
        value: lines,
        limit: WARN_LINES
      })
    }
  }

  return { violations, warnings }
}

function formatFinding(finding) {
  const metric =
    finding.kind === 'complexity'
      ? `complexity ${finding.value}`
      : `${finding.value} lines`
  return `  ${finding.file}:${finding.line} ${finding.name} — ${metric} (limit ${finding.limit})`
}

function main() {
  const results = walkTsFiles(TARGET_DIR).map(checkFile)
  const violations = results.flatMap((result) => result.violations)
  const warnings = results.flatMap((result) => result.warnings)

  if (warnings.length > 0) {
    console.warn(
      `Complexity warnings (${WARN_COMPLEXITY} target complexity, ${WARN_LINES} target lines):\n`
    )
    for (const warning of warnings) {
      console.warn(formatFinding(warning))
    }
    console.warn('')
  }

  if (violations.length === 0) {
    console.log(
      `Complexity gate passed (fail above ${FAIL_COMPLEXITY} complexity or ${FAIL_LINES} lines in src/)`
    )
    return
  }

  console.error('Complexity gate failed:\n')
  for (const violation of violations) {
    console.error(formatFinding(violation))
  }
  process.exit(1)
}

main()
