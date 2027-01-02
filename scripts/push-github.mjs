// Pushes the working tree to GitHub over the REST API instead of git.
//
// Why: this machine can reach api.github.com but not github.com — the DNS for
// github.com answers with an address outside GitHub's ranges (57.155.223.240),
// and even against a real GitHub IP the TLS handshake completes while the HTTP
// data after it never arrives. `git push` therefore hangs forever. The API is
// reachable, so commits are assembled out of Git Data API objects instead:
// blobs, one tree, one commit, then the branch ref.
//
//   node scripts/push-github.mjs --dry-run          # show the plan
//   node scripts/push-github.mjs                    # commit and move the branch
//   node scripts/push-github.mjs --rewrite          # history with no parent
//   node scripts/push-github.mjs --message "..."
//
// The token is read from GITHUB_TOKEN, or from ~/.config/wheatfield/github-token
// (chmod 600). It is never written into the repository.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
// Rewriting means the new commit has no parent, so the commit that carried the
// leaked key and database becomes unreachable and GitHub eventually drops it.
const rewrite = args.includes('--rewrite');
const messageIndex = args.indexOf('--message');
const message = messageIndex >= 0 && args[messageIndex + 1]
  ? args[messageIndex + 1]
  : 'Wheatfield Online: sync';

const OWNER = process.env.WF_GH_OWNER ?? 'Entity328';
const REPO = process.env.WF_GH_REPO ?? 'field-of-vision';
const BRANCH = process.env.WF_GH_BRANCH ?? 'main';

/** The token, or null when there is none. Reading works without one. */
function readToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN.trim();
  const file = path.join(homedir(), '.config', 'wheatfield', 'github-token');
  if (existsSync(file)) {
    const mode = statSync(file).mode & 0o777;
    if (mode & 0o077) console.warn(`[push] 警告：${file} 权限是 ${mode.toString(8)}，建议 chmod 600`);
    return readFileSync(file, 'utf8').trim();
  }
  return null;
}

function requireToken(token) {
  if (token) return token;
  throw new Error(
    '没有 token：设置 GITHUB_TOKEN，或把 PAT 写到 ~/.config/wheatfield/github-token（chmod 600）',
  );
}

const API = 'https://api.github.com';

async function api(token, method, route, body) {
  const response = await fetch(`${API}${route}`, {
    method,
    headers: {
      // Anonymous reads are enough to plan a push against a public repository.
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  if (!response.ok) {
    const detail = json?.message ?? text.slice(0, 200);
    throw new Error(`${method} ${route} → ${response.status} ${detail}`);
  }
  return json;
}

/** mode/sha/path for every file in the local HEAD tree. */
function localTree() {
  const out = execFileSync('git', ['ls-tree', '-r', '-z', 'HEAD'], { cwd: root, maxBuffer: 64 << 20 });
  const entries = [];
  for (const record of out.toString('utf8').split('\0')) {
    if (!record) continue;
    // "<mode> <type> <sha>\t<path>"
    const tab = record.indexOf('\t');
    const [mode, type, sha] = record.slice(0, tab).split(' ');
    if (type !== 'blob') continue;
    entries.push({ mode, sha, path: record.slice(tab + 1) });
  }
  return entries;
}

async function remoteTree(token) {
  try {
    const ref = await api(token, 'GET', `/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`);
    const commit = await api(token, 'GET', `/repos/${OWNER}/${REPO}/git/commits/${ref.object.sha}`);
    const tree = await api(token, 'GET', `/repos/${OWNER}/${REPO}/git/trees/${commit.tree.sha}?recursive=1`);
    const map = new Map();
    for (const entry of tree.tree) {
      if (entry.type === 'blob') map.set(entry.path, entry.sha);
    }
    return { commitSha: ref.object.sha, treeSha: commit.tree.sha, files: map };
  } catch (error) {
    if (/→ 404/.test(error.message)) return null; // empty repository
    throw error;
  }
}

function blobContent(entry) {
  return readFileSync(path.join(root, entry.path));
}

async function push() {
  const token = readToken();
  const local = localTree();
  const remote = await remoteTree(token);
  const remoteFiles = remote?.files ?? new Map();

  const uploads = [];
  const gone = [];
  for (const entry of local) {
    if (remoteFiles.get(entry.path) !== entry.sha) uploads.push(entry);
  }
  const localPaths = new Set(local.map((entry) => entry.path));
  for (const pathname of remoteFiles.keys()) {
    if (!localPaths.has(pathname)) gone.push(pathname);
  }

  console.log(`本地 ${local.length} 个文件 | 远端 ${remoteFiles.size} 个`);
  console.log(`需要上传 ${uploads.length} 个，删除 ${gone.length} 个，其余 ${local.length - uploads.length} 个沿用远端对象`);
  if (gone.length) {
    const leaked = gone.filter((p) => /^server\/(certs|data)\//.test(p) || /\.(pem|key|db)$/.test(p));
    console.log(`  其中敏感文件 ${leaked.length} 个：${leaked.join(', ') || '无'}`);
  }
  if (!uploads.length && !gone.length) {
    console.log('远端已经是最新的，无需推送。');
    return;
  }
  if (dryRun) {
    console.log('\n--dry-run：只列计划，不写入。');
    for (const entry of uploads.slice(0, 20)) console.log(`  + ${entry.path}`);
    if (uploads.length > 20) console.log(`  … 另有 ${uploads.length - 20} 个`);
    for (const pathname of gone.slice(0, 20)) console.log(`  - ${pathname}`);
    if (gone.length > 20) console.log(`  … 另有 ${gone.length - 20} 个`);
    return;
  }

  requireToken(token);
  // Only the differences are sent; everything else is inherited by `base_tree`.
  const entries = [];
  let sent = 0;
  for (const entry of uploads) {
    const content = blobContent(entry);
    const blob = await api(token, 'POST', `/repos/${OWNER}/${REPO}/git/blobs`, {
      content: content.toString('base64'),
      encoding: 'base64',
    });
    entries.push({ path: entry.path, mode: entry.mode, type: 'blob', sha: blob.sha });
    sent += 1;
    if (sent % 20 === 0) console.log(`  已上传 ${sent}/${uploads.length}`);
  }
  for (const pathname of gone) {
    entries.push({ path: pathname, mode: '100644', type: 'blob', sha: null });
  }

  const tree = await api(token, 'POST', `/repos/${OWNER}/${REPO}/git/trees`, {
    ...(remote ? { base_tree: remote.treeSha } : {}),
    tree: entries,
  });
  // --rewrite: no parents, so the previous commit (and everything it carried)
  // becomes unreachable. Otherwise the new commit sits on top of it.
  const commit = await api(token, 'POST', `/repos/${OWNER}/${REPO}/git/commits`, {
    message,
    tree: tree.sha,
    ...(rewrite || !remote ? {} : { parents: [remote.commitSha] }),
  });

  if (remote) {
    await api(token, 'PATCH', `/repos/${OWNER}/${REPO}/git/refs/heads/${BRANCH}`, {
      sha: commit.sha,
      force: true,
    });
  } else {
    await api(token, 'POST', `/repos/${OWNER}/${REPO}/git/refs`, {
      ref: `refs/heads/${BRANCH}`,
      sha: commit.sha,
    });
  }

  console.log(`\n✓ 已推送到 ${OWNER}/${REPO}@${BRANCH} — ${commit.sha.slice(0, 7)}`);
  if (rewrite) {
    console.log('  历史已重写：分支上再也看不到旧提交。');
    console.log('  但注意：旧提交的对象仍可按 SHA 直接读取，直到 GitHub 运行垃圾回收——');
    console.log('  对私钥这类敏感数据，唯一可靠的做法是联系 GitHub Support 清除，并立即更换密钥。');
  }
}

push().catch((error) => {
  console.error(`✗ ${error.message}`);
  process.exit(1);
});
