const path = require('node:path')
const ts = require('typescript')

const root = path.resolve(__dirname, '../..')
const relative = file => path.relative(root, file).split(path.sep).join('/')
const sourceRoot = path.join(root, 'src') + path.sep

function analyze(snapshot, revision) {
    const { config, error } = ts.readConfigFile(path.join(root, 'tsconfig.json'), file => snapshot.get(file))
    if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'))
    const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, root)
    Object.assign(options, { noLib: true, types: [] })

    const host = ts.createCompilerHost(options)
    const diskRead = host.readFile
    const diskExists = host.fileExists
    host.readFile = file => file.startsWith(sourceRoot) ? snapshot.get(file) : diskRead(file)
    host.fileExists = file => file.startsWith(sourceRoot) ? snapshot.has(file) : diskExists(file)
    const program = ts.createProgram([...snapshot.keys()].filter(file => file.startsWith(sourceRoot)), options, host)
    const checker = program.getTypeChecker()
    const files = program.getSourceFiles().filter(file => file.fileName.startsWith(sourceRoot))
    const byDeclaration = new Map()
    const byId = new Map()
    const modules = []

    function location(node) {
        const file = node.getSourceFile()
        return { file: relative(file.fileName), line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 }
    }

    function add(node, name, parent, kind) {
        const { file, line } = location(node)
        const qualified = parent?.kind === 'module' || !parent ? name : `${parent.name}.${name}`
        const key = `${file}::${qualified}`
        const id = byId.has(key) ? `${key}:${line}:${node.getStart()}` : key
        const entry = { id, name: qualified, kind, file, line, calls: [], processes: [], events: [], inputs: [], branches: [] }
        byDeclaration.set(node, entry)
        byId.set(id, entry)
        return entry
    }

    function declare(node, scope) {
        const named = ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isClassDeclaration(node)
        const variable = ts.isVariableDeclaration(node) && node.initializer &&
            (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer) ||
             ts.isNewExpression(node.initializer) || node.name.getText() === 'loop')
        if ((named || variable) && node.name) {
            const parent = scope
            scope = add(node, node.name.getText(), scope, ts.isClassDeclaration(node) ? 'class' : 'symbol')
            if (variable && ts.isNewExpression(node.initializer) && parent.kind === 'module') {
                parent.calls.push({ expression: scope.name, line: scope.line, target: scope.id, deferred: false })
            }
            if (variable) byDeclaration.set(node.initializer, scope)
        } else if (ts.isConstructorDeclaration(node)) {
            scope = add(node, 'constructor', scope, 'symbol')
        }
        ts.forEachChild(node, child => declare(child, scope))
    }

    for (const file of files) {
        const entry = add(file, '模块初始化', null, 'module')
        const imports = file.statements.filter(ts.isImportDeclaration).flatMap(statement => {
            const imported = checker.getSymbolAtLocation(statement.moduleSpecifier)?.declarations?.[0]
            return imported && imported.fileName?.startsWith(sourceRoot) ? [relative(imported.fileName)] : []
        })
        modules.push({ file: entry.file, id: entry.id, imports })
        declare(file, entry)
    }

    function resolve(call) {
        const declaration = checker.getResolvedSignature(call)?.declaration
        if (byDeclaration.has(declaration)) return byDeclaration.get(declaration)
        const name = ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression
        let symbol = checker.getSymbolAtLocation(name)
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
        return symbol?.declarations?.map(item => byDeclaration.get(item)).find(Boolean)
    }

    function functionsIn(node, visit) {
        if (!node) return
        function scan(child) {
            visit(child)
            if (child !== node && ts.isFunctionLike(child)) return
            ts.forEachChild(child, scan)
        }
        scan(node)
    }

    function label(node) {
        if (!node) return ''
        return ts.isStringLiteralLike(node) ? node.text : node.getText()
    }

    function steps(descriptor) {
        if (!descriptor || !ts.isArrayLiteralExpression(descriptor)) return []
        return descriptor.elements.map(step => {
            const parts = ts.isArrayLiteralExpression(step) ? step.elements : null
            const actions = new Set()
            functionsIn(parts?.[1] ?? step, node => {
                if ((ts.isReturnStatement(node) && node.expression) ||
                    (node === parts?.[1] && ts.isArrowFunction(node) && !ts.isBlock(node.body)) ||
                    (node === step && ts.isArrowFunction(node) && !ts.isBlock(node.body))) {
                    const code = (node.expression ?? node.body).getText()
                    for (const match of code.matchAll(/\b(?:OK(?:_STOP_(?:CURRENT|NEXT|CUSTOM))?|STOP_(?:SLEEP|ERR|STUCK))\b/g)) {
                        actions.add(match[0])
                    }
                }
            })
            const jumps = [...step.getText().matchAll(/OK_STOP_CUSTOM\s*,\s*(['"`])([^'"`]+)\1/g)].map(match => match[2])
            return {
                ...location(step),
                label: parts ? label(parts[0]) : '',
                condition: parts?.length === 3 ? label(parts[1]) : '',
                jump: label(parts?.[2]),
                jumps: [...new Set(jumps)],
                actions: [...actions],
                code: step.getText()
            }
        })
    }

    function collect(node, owner, deferred) {
        const scope = byDeclaration.get(node)
        if (scope && scope !== owner) {
            owner = scope
            deferred = false
        } else if (ts.isFunctionLike(node) && !scope) {
            deferred = true
        }
        if (ts.isIfStatement(node) && /\breturnCode\b/.test(node.expression.getText())) {
            owner.branches.push({ ...location(node), condition: node.expression.getText(), code: node.thenStatement.getText() })
        }
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
            const expression = node.expression.getText()
            const target = resolve(node)
            const { line } = location(node)
            const args = [...(node.arguments ?? [])]
            const argumentLabels = args.map(arg => label(arg))
            const call = { expression, line, target: target?.id ?? null, deferred }
            if (argumentLabels.every(arg => arg.length < 100)) call.arguments = argumentLabels
            if (ts.isVariableDeclaration(node.parent) && node.parent.initializer === node) {
                call.result = node.parent.name.getText()
            }
            if (target?.id !== owner.id) owner.calls.push(call)

            const api = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ''
            if (api === 'createProc') {
                const description = label(args[1])
                owner.processes.push({ line, description, initial: label(args[2]) || 'false', descriptor: label(args[0]), steps: steps(args[0]) })
            }
            if (api === 'trigger' || expression.endsWith('.timer.add')) {
                const kind = api === 'trigger' ? label(args[0]) : 'timer'
                owner.events.push({ line, kind, code: node.getText() })
            }
        }
        ts.forEachChild(node, child => collect(child, owner, deferred))
    }

    for (const file of files) collect(file, byDeclaration.get(file), false)
    for (const entry of byId.values()) {
        for (const call of entry.calls) {
            if (call.target) byId.get(call.target).inputs.push({ from: entry.id, line: call.line })
        }
    }

    const entryModule = modules.find(module => module.file === 'src/main.ts')
    const loop = [...byId.values()].find(entry => entry.file === entryModule?.file && entry.name === 'loop')
    const diagnostics = program.getSyntacticDiagnostics().map(diagnostic => ({
        message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
        file: diagnostic.file ? relative(diagnostic.file.fileName) : '',
        line: diagnostic.file ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1 : null
    }))
    return { revision, entry: entryModule?.id, loop: loop?.id, modules, symbols: [...byId.values()], diagnostics }
}

module.exports = { analyze, root }
