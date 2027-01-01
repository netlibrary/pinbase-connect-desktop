import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commandKind } from './command-kind.mjs'

const all = (kind, commands) => assert.deepEqual(commands.filter(command => commandKind(command) !== kind), [])

test('ein Testlauf wird am Befehl erkannt, in jeder Shell und mit allem, was davor steht', () => {
  all('TESTING', ['npm test', 'npm t', 'npm run test:unit -- --watch=false', 'npm --prefix app test', 'pnpm -C app test', 'yarn vitest run', 'npx vitest run a.test.ts',
    'pnpm exec playwright test', 'npx.cmd playwright test --grep "x y"', 'cd frontend && CI=1 npx vitest', '$env:CI="1"; npm test', 'node --test device.test.mjs',
    'node --import ./x.mjs --test', 'node chat/core.test.mjs', 'node node_modules/vitest/vitest.mjs run', 'pytest -q', 'python -m pytest tests', 'uv run pytest', 'poetry run python -m unittest',
    'python manage.py test', 'cargo test', 'cargo +nightly test', 'go test ./...', 'dotnet test', './gradlew :app:testDebug', 'gradlew.bat check', 'mvn -q verify', 'make test', 'make unit-tests', 'nx app:test', 'gradlew connectedAndroidTest',
    'bash C:/x/bau/test.sh tests/a.test.ts', './run-tests.sh', 'timeout 60 npm test 2>&1 | tail -n 20', '(cd a && npm test)', 'for f in a b; do npm test; done',
    '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command \'npm test\'', "/bin/bash -lc 'cd a && npm run e2e'", 'cmd /c npm test', '& "C:\\Program Files\\nodejs\\node.exe" --test',
    'cat > a.txt <<EOF\nHallo\nEOF\nnpm test', 'bundle exec rspec', 'php artisan test', 'npx turbo run test'])
})

test('nur gelesen heißt lesen, auch über mehrere Befehle und mit verworfener Ausgabe', () => {
  all('READING', ['cat notiz.txt', "sed -n '1,20p' a.txt", 'cd src && rg -n "npm test" | head', 'ls -la; echo fertig', 'find . -name "*.ts" 2>/dev/null', 'grep -r x . 2>&1',
    'type C:\\a\\b.txt', 'Get-ChildItem -Recurse | Select-String x', '(Get-Content a.txt)', '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command \'Get-Content notiz.txt\'',
    "bash -lc 'cat a && ls'", '$x = Get-Content a.txt'])
})

test('alles andere ist Arbeit im Terminal, auch wenn darin von Tests die Rede ist', () => {
  all('TERMINAL', ['', undefined, null, 7, 'git status', 'npm run build', 'npm install --save-dev vitest', 'pnpm add jest', 'git commit -m "a; npm test"', "git commit -m 'npm test'", 'test -f a.txt',
    'echo npm test', 'cat a > b', 'cat a && rm b', 'find . -name x -delete', 'sed -i s/a/b/ c', 'node -p 6*7', 'node scripts/latest.mjs', 'cat > test.txt <<EOF\nnpm test\nEOF', "python - <<'X'\npytest\nX",
    'python -c "npm test"', 'rm -rf tests', 'mkdir test', 'bash -c "bash -c \'bash -c \\"bash -c x\\"\'"', 'echo x > a.test.mjs', 'docker run x', 'make latest', 'gradlew assemble'])
})

test('ein Name mit vielen Trennzeichen hält die App nicht auf', () => {
  const name = 'bash ./test' + '_a'.repeat(30), start = performance.now()
  commandKind(name)
  // Erst der kurze Name, damit ein Rückfall hier scheitert und nicht für immer rechnet.
  assert.ok(performance.now() - start < 500)
  const parts = ['_a', '-a', '.a', '_', '-', '.', '_-', '.-', 'test-', 'test_', 'test.', '.test', 'tests:', ':test', 'aTest', '-test', 'e2e-']
  for (const before of ['', 'test', 'tests_', 'e2e-', 'run-all-test', 'test-results/x/test-'])
    for (const part of parts)
      for (const count of [30, 100, 4000])
        for (const program of ['node', 'bash', 'make', 'npm run', 'python', '']) commandKind(program + ' ' + before + part.repeat(count))
  assert.ok(performance.now() - start < 5000)
  all('TESTING', ['bash ./test_a_b-c.d.sh', 'node test-results.js', 'bash test.sh', './run_all_tests.ps1', 'python e2e_' + 'a_'.repeat(100) + '.py'])
  all('TERMINAL', ['node test-results/x/test-failed-1-agent-activity-two-runs-at-the-same-time-stop-only-one-of-them-1440-dark-en.png', 'bash testing.sh', 'bash test_' + 'a'.repeat(300) + '.sh'])
})

test('auch ein sehr langer oder kaputter Befehl ist sofort eingeordnet', () => {
  const start = performance.now()
  for (const command of ['<<a '.repeat(50_000), '"'.repeat(200_001), '\\"'.repeat(100_000), '>'.repeat(100_000), 'bash -c '.repeat(30_000), 'x=1 '.repeat(50_000), '<<a\n'.repeat(50_000)]) commandKind(command)
  assert.ok(performance.now() - start < 2000)
})
