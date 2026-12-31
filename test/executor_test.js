// Tests the executor without starting the server. Needs sqlite3, python3 and node.
//   node test/executor_test.js
const assert = require('assert');
const { executeCode } = require('../src/executor');

const run = async (language, content, timeout = 3000, stdin = '') => (await executeCode(language, [{ content }], stdin, [], timeout)).run;
const sql = (content, timeout) => run('sqlite3', content, timeout);
const rows = async content => {
    const result = await sql(content);
    assert.strictEqual(result.stderr, '', content);
    return JSON.parse(result.stdout || '[]');
};

const ENDLESS = 'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n) SELECT count(*) FROM n;';
const ALL_TABLES = {
    Departments: null, Employees: null, Teams: null, Players: null, Matches: null, Books: null, Members: null, Loans: null,
    Movies: null, Theaters: null, Showtimes: null, Bookings: null,
    Branches: 6, Students: 40, Courses: 10, Enrolments: null, Customers: 30, Products: 22, Orders: 80, OrderItems: null,
    Staff: 11, Shifts: 3, Accounts: 8, Transactions: 90
};

const tests = {
    'an endless query is stopped, and the runner stays free': async () => {
        const start = Date.now();
        const results = await Promise.all(Array.from({ length: 6 }, () => sql(ENDLESS, 700)));  // more than the 4 parallel jobs
        assert.ok(results.every(r => r.signal === 'SIGKILL'));
        assert.ok(Date.now() - start < 5000);
        assert.deepStrictEqual(await rows('SELECT 1 AS ok;'), [{ ok: 1 }]);
    },
    'a program started by the code is stopped too': async () => {
        const start = Date.now();
        const result = await run('python', 'import subprocess\nprint("started", flush=True)\nsubprocess.run(["sleep", "20"])', 1500);
        assert.strictEqual(result.signal, 'SIGKILL');
        assert.strictEqual(result.stdout, 'started\n');
        assert.ok(Date.now() - start < 5000);
    },
    'code that ends before reading its input does not crash the runner': async () => {
        assert.strictEqual((await run('python', 'print("done")', 3000, 'x'.repeat(5000000))).stdout, 'done\n');
        assert.strictEqual((await sql(ENDLESS + '\n' + '-- filler\n'.repeat(100000), 500)).signal, 'SIGKILL');
    },
    'too much output is still refused': async () => {
        await assert.rejects(run('python', 'while True: print("x" * 1000)'), { code: 'OUTPUT_LIMIT_EXCEEDED' });
    },
    'input still reaches the code': async () => {
        assert.strictEqual((await run('python', 'print(input()[::-1])', 3000, 'abc')).stdout, 'cba\n');
        assert.strictEqual((await run('javascript', 'console.log(1 + 1)')).stdout, '2\n');
    },
    'SQL errors show the line number of the user': async () => {
        const result = await sql('SELECT 1;\nSELECT 2;\nSELEC 3;');
        assert.match(result.stderr, /near line 3:/);
        assert.notStrictEqual(result.code, 0);
    },
    'every sample table can be used by its plain name': async () => {
        for (const [table, count] of Object.entries(ALL_TABLES)) {
            const [{ n }] = await rows(`SELECT count(*) AS n FROM ${table};`);
            assert.ok(count === null ? n > 0 : n === count, `${table} has ${n} rows`);
        }
    },
    'users can create tables with the same names as the practice tables': async () => {
        // the starter code of the website's SQL editor
        const starter = "CREATE TABLE Students (\n id INT PRIMARY KEY,\n name VARCHAR(50),\n age INT\n);\nINSERT INTO Students VALUES (1, 'Ravi', 15);\nSELECT * FROM Students;";
        assert.deepStrictEqual(await rows(starter), [{ id: 1, name: 'Ravi', age: 15 }]);
        for (const table of ['Customers', 'Products', 'Orders', 'Accounts', 'Courses', 'Staff', 'Transactions']) {
            assert.deepStrictEqual(await rows(`CREATE TABLE IF NOT EXISTS ${table} (a INT); INSERT INTO ${table} VALUES (7); SELECT * FROM ${table};`), [{ a: 7 }]);
        }
    },
    'SHOW TABLES and DESCRIBE work': async () => {
        const tables = (await sql('SHOW TABLES;')).stdout;
        assert.ok(tables.includes('Employees') && tables.includes('Students'));
        assert.ok((await sql('DESCRIBE Products;')).stdout.includes('price'));
    },
    'a problem can start with an empty database': async () => {
        assert.deepStrictEqual(await rows('.open :memory:\nCREATE TABLE Books (id INT); SELECT count(*) AS n FROM sqlite_master;'), [{ n: 1 }]);
        assert.notStrictEqual((await sql('.open :memory:\nSELECT * FROM Students;')).stderr, '');
    },
    'the practice data has the cases the lessons need': async () => {
        const check = async (query, wanted) => assert.ok(wanted((await rows(`SELECT (${query}) AS n;`))[0].n), query);
        const some = n => n > 0, none = n => n === 0;
        await check('SELECT count(*) FROM Students WHERE city IS NULL', some);
        await check('SELECT count(*) FROM Students WHERE branch_id IS NULL', some);
        await check('SELECT count(*) FROM Enrolments WHERE marks IS NULL', some);
        await check('SELECT count(*) FROM Branches WHERE id NOT IN (SELECT branch_id FROM Students WHERE branch_id IS NOT NULL)', some);
        await check('SELECT count(*) FROM Customers WHERE id NOT IN (SELECT customer_id FROM Orders)', some);
        await check('SELECT count(*) FROM Products WHERE id NOT IN (SELECT product_id FROM OrderItems)', some);
        await check('SELECT count(*) FROM (SELECT email FROM Customers WHERE email IS NOT NULL GROUP BY email HAVING count(*) > 1)', some);
        await check('SELECT count(*) FROM Staff s JOIN Staff m ON s.manager_id = m.id WHERE s.salary > m.salary', some);
        await check('SELECT count(*) FROM (SELECT SUM(amount) OVER (PARTITION BY account_id ORDER BY id) b FROM Transactions) WHERE b < 0', none);
        for (const db of ['main', 'college', 'shop', 'bank']) assert.deepStrictEqual(await rows(`PRAGMA ${db}.foreign_key_check;`), [], db);
    }
};

(async () => {
    let failed = 0;
    for (const [name, test] of Object.entries(tests)) {
        try {
            await test();
            console.log('ok   ', name);
        } catch (err) {
            failed += 1;
            console.log('FAIL ', name, '\n', err.message);
        }
    }
    console.log(failed ? `${failed} failed` : `All ${Object.keys(tests).length} tests passed`);
    process.exit(failed ? 1 : 0);
})();
