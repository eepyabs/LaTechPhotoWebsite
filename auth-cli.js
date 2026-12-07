#!/usr/bin/env node
// Admin bootstrap and recovery. Passwords are prompted, never passed as argv,
// so they never land in shell history or `ps` output.
const readline = require('node:readline');
const { openAuth, AuthError } = require('./auth-store');

const usage = `Usage:
  npm run auth:create-admin                create the first admin (refuses if one exists)
  npm run auth:create-admin -- --force     create another admin even when one exists
  npm run auth:create-user -- <login>      create a member account
  npm run auth:reset-password -- <login>   set a new password for an account`;

// One shared readline for the whole run. Questions wait on a line FIFO rather
// than rl.question(): piped stdin delivers every line at once, and a per-call
// interface or question would silently drop the buffered lines.
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
let muted = false;
rl._writeToOutput = s => { if (!muted) rl.output.write(s); else if (s) rl.output.write('*'); };
const queuedLines = [];
let waiting = null;
rl.on('line', line => { if (waiting) { const w = waiting; waiting = null; w(line); } else queuedLines.push(line); });
rl.on('close', () => { if (waiting) { const w = waiting; waiting = null; w(null); } });

function ask(question, { hidden = false } = {}) {
    muted = hidden;
    process.stdout.write(question);
    return new Promise((resolve, reject) => {
        const finish = line => {
            muted = false;
            if (line === null) return reject(new Error('Input ended before all prompts were answered.'));
            if (hidden) process.stdout.write('\n');
            resolve(line);
        };
        if (queuedLines.length) finish(queuedLines.shift()); else waiting = finish;
    });
}

async function askNewPassword() {
    for (;;) {
        const password = await ask('Password (10+ characters): ', { hidden: true });
        const again = await ask('Repeat password:            ', { hidden: true });
        if (password !== again) { console.error('Passwords did not match, try again.'); continue; }
        return password;
    }
}

async function main() {
    const [command, ...args] = process.argv.slice(2);
    if (!command) { console.error(usage); process.exitCode = 2; return; }
    const auth = openAuth();
    try {
        if (command === 'create-admin') {
            if (auth.countAdmins() > 0 && !args.includes('--force')) {
                throw new Error('An active admin already exists. Use --force to add another.');
            }
            const login = (await ask('Admin login: ')).trim().toLowerCase();
            const password = await askNewPassword();
            const user = auth.createUser({ login, password, role: 'admin' });
            console.log(`Created admin ${user.login} (id ${user.id})`);
        } else if (command === 'create-user') {
            const login = args[0];
            if (!login) throw new Error(`Missing login.\n${usage}`);
            const password = await askNewPassword();
            const user = auth.createUser({ login, password, role: 'member' });
            console.log(`Created member ${user.login} (id ${user.id})`);
        } else if (command === 'reset-password') {
            const login = args[0];
            if (!login) throw new Error(`Missing login.\n${usage}`);
            const user = auth.getUserByLogin(login);
            if (!user) throw new Error(`No account with login: ${login}`);
            auth.setPassword(user.id, await askNewPassword());
            console.log(`Password reset for ${login}; their sessions were logged out.`);
        } else {
            throw new Error(`Unknown command "${command}".\n${usage}`);
        }
    } catch (error) {
        console.error((error instanceof AuthError || /Missing|Unknown|exists|No account|Input ended|Password must/.test(error.message))
            ? error.message : error);
        process.exitCode = 1;
    } finally {
        auth.close();
    }
}

main().finally(() => rl.close());
