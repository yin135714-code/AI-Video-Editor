import { execFileSync } from 'node:child_process'
const git = (...args) => execFileSync('git', args, { maxBuffer: 8 * 1024 * 1024 })
const list = process.argv.includes('--all')
  ? ['ls-files', '-z']
  : ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']
for (const path of git(...list)
  .toString()
  .split('\0')
  .filter(Boolean)) {
  if (
    !/^(?:\.gitignore|\.githooks\/pre-commit|(?:AGENTS|CHANGELOG|README)\.md|package(?:-lock)?\.json|(?:core|tests|scripts)\/[\w.-]+\.mjs|scripts\/[\w.-]+\.(?:sh|swift)|docs\/[\w.-]+\.md|config\/[\w.-]+\.example\.json|templates\/[\w.-]+\.html)$/.test(
      path,
    ) ||
    !/^100(644|755) /.test(git('ls-files', '--stage', '--', path).toString())
  )
    throw Error('不在提交白名单 ' + path)
  const bytes = git('show', ':' + path)
  if (
    bytes.length > 1024 ** 2 ||
    bytes.includes(0) ||
    /(?:-----BEGIN (?:RSA |OPENSSH )?PRIVATE KEY|(?:sk-|gh[pousr]_|github_pat_)[A-Za-z0-9_-]{20,}|(?:token|api[_-]?key|password)\s*[=:]\s*['"][^'"]{10,}|\/Users\/[\w.-]+\/)/i.test(
      bytes.toString(),
    )
  )
    throw Error('疑似私有数据或大文件 ' + path)
}
