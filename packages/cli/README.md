# linea-cli

The terminal side of LINEA. It does what the web interface does, and it also lets you **take lines, products, modules and metamodels
onto your machine**, work on them in your editor, and send the changes back.

```bash
linea login                       # once: the server and your git host (GitLab or GitHub)
linea get gis-apps                # the line and its products, as real git clones (again later: updates them)
cd ~/linea/gis-apps
linea open                        # VS Code, with the line and the modules it uses
linea check                       # do the modules fit? do the products' models?
linea push -m "Add reports"       # checks, commits, pushes a branch and opens the merge/pull request
linea open --web                  # the same line in the web interface
linea view src/app.tsx            # any file, with its syntax highlighted
linea ln show --tab graph        # what the line uses, drawn
```

Every command works in two ways, with the same words: as `linea <command>` in a shell (scripts, CI), and as `<command>` (or
`/<command>`) in the interactive window that `linea` alone opens.

## Install

Requires [Bun](https://bun.sh) and `git`.

```bash
bun add -g @lbdudc/linea-cli     # then: linea
bunx @lbdudc/linea-cli           # or run it once without installing
```

From a checkout of [lbdudc/linea](https://github.com/lbdudc/linea): `npm install && npm run build -w @lbdudc/linea-cli`, then `bun packages/cli/dist/index.js`.

## Who does what

| You… | Typical session |
|---|---|
| **develop a line** | `get gis-apps` → `cd` → `open` → edit → `check` → `push` |
| **configure products** | `product new shop --features A,B` → `product show shop` → `open shop:datamodel` → `check shop` → `generate shop` |
| **write modules or metamodels** | `module new auth` → edit → `check auth` → `module publish auth --bump minor --to my-group`; to change one that exists: `get github:acme/auth` |
| **use LINEA from CI** | `linea --json check` (exit code 1 when something does not fit) |
| **make a project of metamodels** | `ln new stations --project --metamodels datamodel` → `add sensors` → `product new shop` → `open shop:datamodel` → `check shop` |
| **start on your laptop** | `mode offline` → `ln new gis` → `module list --remote` → `add github:acme/auth` → (later) `mode server`, `login`, `push` uploads it to LINEA |

## Where you are decides what is meant

Like `git`, a command acts on what the current folder is:

- inside a **product** (`gis-apps/shop`): `check`, `generate`, `product show`, `open`… are about that product;
- inside a **line** (`gis-apps`): about the line, and `status`, `get`, `push` also take its products along;
- inside a **module or metamodel** folder: `check`, `get`, `status`, `push`, `module publish`… are about that package.

Anywhere else, name what you mean (`check shop`, `open auth`, `show shop`; a name that is of more than one thing is refused, saying which there are), or move there: in a shell with your own `cd`, in the
window with `cd <spl>` (`cd gis-apps`, `cd shop`: the names, not paths).

A **workspace** is a folder (`linea init`) with `modules/` and `metamodels/` next to your lines, the way the modules a line uses are looked
for. Nothing has to be put in it first: a new line takes the feature metamodel from the git host (`gitlab:linea/metamodels/featuremodel`,
or `LINEA_FEATURE_METAMODEL`) unless the workspace has its own `metamodels/featuremodel` (a copy of the host's, from `get`, is still named
by its place on the host, so it is the same one the modules of the host ask for), and `add <name>` (or `add gitlab:…`) uses any module or
metamodel of the host. `linea config workspace <folder>` sets the default one; standing in a workspace uses it.

## Between LINEA and your machine: two verbs

- **`get`** brings things down: `get gis-apps` clones the line and its products; if you already have them it updates them (`get` on its own,
  inside a line, updates that line and its products; inside a module or metamodel, that one; in your workspace, all of them, your copies of
  modules and metamodels included).
- **`push`** sends things up: it checks, commits, pushes a branch and opens the merge/pull request. If the line was made here and LINEA
  does not have it yet, `push` uploads it first.

And what you create goes where you are working: in **server mode**, signed in, `ln new` makes the line **on LINEA and brings it to your
folder**, and `product new`, inside a line that is on LINEA, makes the product there and brings it into the line's folder. **Offline**
it is made only here (`push` uploads it later). `ln list` shows both sides in one list: *here + LINEA*, *here only*, *LINEA only*.

Changing something that LINEA has is always the same loop: `get` it, change it in your folder, `push` it. That is why there is no
`rename`, `delete` or `update` of things on the server from here: do those in the web interface, and `get` the result.

## Two modes: server and offline

linea is always in one of two modes, and it tells you which wherever you look:

| Mode | What it means | Shown as |
|---|---|---|
| **server** | works with the LINEA server and the remotes it has: your lines there, `push`, pipelines, `ln new` on LINEA | `● server linea.example.org · GitLab as ana` |
| **offline** | this machine only: lines in folders, `generate` here, nothing asks the server | `○ offline · this machine only` |

`◐ server … · not signed in` means the server is wanted but there is no sign-in (`login`), and `◐ … session expired` that it has to be
renewed (`login` again). That line is the status bar of the window, the top of the welcome, and what a command that talks to the server
prints on stderr before it runs (never with `--json`, and never on stdout, so scripts read the same output as before).

- `mode` shows it; `mode server` / `mode offline` choose it (kept between runs). `login` makes it `server` and says so.
- `--offline` makes one command offline. `LINEA_MODE=server|offline` does it for one run.
- **linea never switches by itself.** A command that needs the server says so offline (`✗ product logs needs the LINEA server, and linea
  is offline … Switch: mode server`); in server mode with no sign-in, only what needs LINEA refuses and says `login` (or `--offline`): the server's commands
  (`admin`, `remote`, `product logs`…), `get` of a line that is not here, `push` of a line or product made here. What does not need it
  works here and says so: `ln new` and `product new` make it here (`push`, after `login`, makes it on LINEA and uploads it; `status`
  and `product list` say *not on LINEA yet* meanwhile), `get` of a line that is here updates it with git, and `ln list`, `module list`, `metamodel list` and `product show`
  show what is here (`login` adds what LINEA says). If the server cannot be reached, it says so and suggests `mode offline`.
- Commands about folders (`check`, `fm`, `generate`, `open`, `product list`…) work in both modes.

(The word *local* is the **server's** own git host, shown as **LINEA git**; the CLI's no-server state is *offline*.)

## One server, several remotes

A LINEA server connects to **remotes** (git hosts): its own git (**LINEA git**, `local`), **GitLab** and **GitHub**, any of them on. You
point linea at one server (`config server <url>`; `remote` shows the remotes it has; changing it signs you out, so it asks for `--yes`).

| Command | What it does |
|---|---|
| `remote` | the remotes of the server, the one you work on (`●`), your account on each, and how to sign in with each |
| `remote use <name>` | work on another remote. The server keeps the choice for your account, so **the web page follows** (and the other way round: `whoami` asks again) |
| `remote link <name> [--device]` | add your account on another remote (browser, or a code on a machine with no browser). LINEA git accounts cannot be linked: they sign in with a password |
| `remote unlink <name>` | forget an account (not the one you sign in with) |
| `whoami` | mode, server, who you are, the remote you work on, the accounts you have, and where git access comes from |

Lists, new lines and products, and the git access (`get`, `push`) are always of the remote you work on.

## Configuration

| | Default | Purpose |
|---|---|---|
| `LINEA_BASE_URL` / `config server <url>` | `http://localhost:3000` | the LINEA server |
| `config workspace <folder>` | OS data folder | where lines, modules and metamodels live |
| `config editor <command>` | `$VISUAL`, `$EDITOR`, then `code`, `cursor`, `codium`, `windsurf` | what `open` starts |
| `config theme <name>` / `LINEA_THEME` | `linea` | the colours of the window: `linea` (the web interface, dark), `linea-light`, `ember` (orange on neutral dark), `mono`; `config theme` lists them. Applies the next time `linea` opens |
| `GITLAB_TOKEN` / `GITHUB_TOKEN` / `LINEA_GIT_TOKEN`, `GIT_PROVIDER`, `GITLAB_HOSTNAME`… | from `login` | the git host, when you work without the server |
| `LINEA_TRUSTED_NAMESPACES` | anywhere | where modules and metamodels may come from (they carry scripts that run here) |
| `LINEA_REGISTRY` | unset | the repository with the catalog of registered modules and metamodels (`gitlab:group/repo`, `github:owner/repo`): `module list --remote` shows what is registered there (otherwise every repository with the topic); `registry list/add/remove` manage it. It only lists: it does not limit what a line may use |
| `LINEA_TOKEN` | – | a development JWT that replaces `login` |
| `LINEA_OAUTH_PORT` | `53682` | the port `login` listens on (it has to be registered as a redirect URI) |
| `LINEA_DEBUG` | unset | `1`: the git credential helper writes one line per request to `~/.linea/credential.log` (host, answered or not; never the token) |
| `LINEA_HOME` | `~` | where `.linea/credentials.json` is kept (mode 0600). The window, every `linea` in a shell and git's credential helper share it: it is written whole (never half), a copy that cannot be read is never overwritten, and the window takes a `login`, `logout` or `mode` made in a shell before its next command |

Bun reads a `.env` in the folder you start from; `bun --no-env-file` ignores it.

## Signing in

`login [remote]` signs in to the server **through** one of its remotes (the primary one when you do not say; `remote` lists them):

| How | Command | For |
|---|---|---|
| browser | `login gitlab` (or `github`) | the usual one: opens your browser on the remote (loopback `http://127.0.0.1:53682/callback`; `LINEA_OAUTH_PORT` changes the port, and the OAuth application has to accept it) |
| code | `login gitlab --device` | a machine with no browser (SSH, a container): it shows an address and a code, you approve on another screen |
| token | `login gitlab --token <token or file>` | a personal access token of the remote (GitLab: `api`; GitHub: `repo`), **for someone who has signed in to LINEA once before** (a token never makes a new account). Also kept as your git access for that remote |
| password | `login local --username ana --password <password or file>` | LINEA git accounts (`LINEA_PASSWORD` works too); `login local --token <git token>` uses the account's git token |

When it comes back the CLI has **both** things it needs: a session on the LINEA server, and your own access to the git host, which the
server hands over once (`/api/users/git-credentials`). `--device` and the server-side `--token` need a server that has them (`remote`
lists `code` and `token` per remote); an older one answers with a clear message, and `login --token` still gives git access there.

A **personal token** is kept **per remote** and over whatever the server says later, so `remote use` back to that remote gives it again.
It is never printed. Git access belongs to the server it came from: `config server <other-url>` leaves the other's behind, and `doctor` says
where the access in use comes from.

The access is also what `git` uses: a clone is configured with `linea` as its credential helper for that host, so a plain `git push`
or `git pull` inside it works too, and no token is written into any repository.

## Commands

`linea help` lists them, `linea help <command>` explains one (`help product`, `help ln new`).
Anything marked `local` or `cloud` works only there.
A command does the same, and fails with the same message, in the window and as `linea <command>` (`/ln list` works in both).
A flag the command does not have is refused, with the nearest one it has.

### Get started

| | |
|---|---|
| `login`, `logout`, `whoami` | the server and the git host (cloud) |
| `config [workspace\|editor\|server] [value]` | the settings |
| `init [folder]` | make a folder a workspace |
| `cd [name]` | in the window: move into a line, a product, a module or a metamodel **by its name** (a product of the line you are in, a line, a module or a metamodel of your workspace; when a name is of more than one, it says so and you go by its folder: `cd ./shop`); `cd ..` goes up, `cd` alone to the workspace. Tab completes the names. A shell has its own `cd` |
| `doctor [--online]` | check that everything is in place |

### LINEA ⇄ your machine

| | |
|---|---|
| `get [line[:product] \| module \| metamodel \| gitlab:group/project \| https://host/group/project] [--line\|--module\|--metamodel] [--products all\|none\|a,b] [--dir folder]` | bring a line and its products (real git clones; the products sit inside the line's folder), or a module or metamodel of the host, or update what you have: with no name, the module or metamodel you are in, the line (and products) you are in, or at the workspace every line and every copy of a module or metamodel (fast-forward only). A line can be named by where its repository is, too; a place that is not one of your lines is taken as a module or metamodel. Tab after `get ` completes the lines LINEA has, marking which you already have, then the modules and metamodels; after `get gitlab:` or `get https://`, where your lines and the packages of the host are |
| `status [--fetch]` | branch, changes and what to push or get: for the line you are in and its products, the module or metamodel you are in, or at the workspace every copy `get` updates |
| `push [-m message] [--direct] [--no-check]` | check, commit, push a branch `linea/<you>/<what>` and open the merge/pull request: of the product you are in; of the line you are in and its products (a line made here is uploaded first); of the module or metamodel you are in, to its own repository (one made here has none: `module publish` puts it on the host); at the workspace, of every line. `--direct` pushes to the default branch |
| `open [what] [--editor name] [--print]` | the line (as a VS Code workspace with its modules), a product, `shop:datamodel`, `fm`, a module, a path |
| `open --web`, `open --repo` | the same thing in the LINEA web interface, or on the GitLab/GitHub page |
| `open --folder`, `--terminal`, `--path` | show it in the file manager, open a terminal in it, copy its path |
| `view <file>[:line] [--lines a-b] [--plain]` | the file with its syntax highlighted: in the window, in the code panel; in a shell, printed with colours and line numbers (neither when piped) |

Names that were folded into others (`clone`, `pull`, `link`, `web`, `repo`, `browse`, `reveal`, `copy`, `terminal`, `server`, `publish`, `fm metric`, `fm edit`, `reconcile`, `namespaces`…) no longer exist: typing one says what to type instead (see *Renamed in 0.2*).

### lines, the feature model and products

| | |
|---|---|
| `ln list`, `ln show [line] [--tab overview\|products\|modules\|model\|graph]` | your lines, here and on LINEA in one list, one row each (name, where it is, version), coloured by where each is (green: here and on LINEA, yellow: only here, cyan: only on LINEA); what one is made of (for one of modules: the modules it names and what they bring in), its products, and whether LINEA has it |
| `ln new [name] [--kind modular\|project\|plain] [--modules a,b] [--metamodels a,b] [--offline]` | made of modules by default; `--plain` is the classic kind (a feature model and nothing else: the data model and the sensors are metamodels of modules). In server mode, signed in, it is made on LINEA (on the remote you work on) and comes to your folder; offline (or `--offline`), or not signed in, it is made here and says so |
| `add <module\|metamodel> [range] [--workspace]`, `remove <module\|metamodel>` | choose the modules of a line of modules, or the metamodels of a project. A name (`add gismodel`) is looked for on the git host first (GitLab or GitHub, whichever you are signed in to) and pinned to its latest major, then in your workspace; `--workspace` takes your copy (one you are working on: LINEA cannot use it until it is published). A location (`gitlab:group/project`, `github:owner/repo`) is used as it is. Signed out, with a revoked token or with no network, a module or metamodel of the host that is in your workspace (`get` puts it there) is read from that copy, with the versions the host published as the copy's tags `vX.Y.Z` have them (not the folder as it is now, which may be ahead), and named by its location on the host, so the line still works and LINEA can use it after `push`; one that is not in your workspace says so (signed in, `get <location>` brings it). What they need comes with them, and nothing is kept unless it checks out. `remove` takes the name or the location. The feature metamodel cannot be removed. On a line that is on LINEA too, signed in, the change is made there as well (as the web makes it: LINEA commits it to the line's repository on GitLab or GitHub) and your copy follows; if LINEA refuses it, nothing changes here either, and a package that is only in your workspace is refused until it is published. Signed out or with `--offline` it is made here only, and `push` sends it |
| `ln show [line] --tab graph [--tree] [--no-metamodels]` | what the line uses and who requires what, drawn as boxes (or a tree): the same graph as the web interface's composition view |
| `update [module]` | take the newest versions the ranges allow and pin them in `linea.lock.json`; on a line that is on LINEA too, there as well (as `add`) |
| `ln delete <spl> --yes` | delete it from this machine (irreversible, products included); LINEA keeps its own copy |
| `delete <name> --yes` | delete the line, product, module or metamodel you name from this machine (irreversible; LINEA keeps its own copy); a name of more than one is refused with which to use (`ln delete`, `product delete`, `module delete`, `metamodel delete`) |
| `show [name] [--tab name]` | the page of what you are in, or of the line, product, module or metamodel you name; a name of more than one is refused with which to use (`ln show`, `product show`, `module show`, `metamodel show`) |
| `check [line\|product\|module\|metamodel]` | a line (its modules fit), a product (its models and features fit) or a package, by what you name or where you are |
| `fm show\|analyze [--metric name]` | the feature model (to change it: `open fm`) |
| `product new <name> [--features A,B] [--from spec.json] [--offline]` | a product; in a line that is on LINEA, signed in, it is made there and comes into the folder; signed out or offline it is made here, the line's git leaves it out, and `push` (signed in) makes it on LINEA and uploads it. In a line made here it is made here, and `push` uploads it with the line. For a line of modules it starts with a model of each metamodel it needs |
| `product list\|show\|rename\|delete` | the products of the line you are in (here, on this machine); `show` has its features, its models and what is missing, and the merge requests LINEA knows of |
| `product features <product> [--add A,B] [--remove C]` | the features a product selects |
| `generate [product] [--preview [dir]] [--zip [file]] [--remote [--bump patch\|minor\|major] [--no-wait]]` | derive it here, into the product's folder (then `push`); `--preview` and `--zip` leave it alone; `--remote` has LINEA derive it, open its merge requests and follow its pipeline (`--no-wait` does not) |
| `product pipeline [product] [--retry] [--watch]` | the pipeline of the last commit on LINEA: its jobs, and what the failed one printed; `--retry` runs the failed jobs again |
| `product changes [product] [version]` | what a version changed in its specification against the one before it |
| `product deployment [product]` | what is saved on LINEA that no generation has put in the code yet |
| `product rollback <version> [product] [--no-generate]` | go back to the content of an earlier version: restored, and generated on LINEA as a new version |

### Modules and metamodels (the same verbs for both)

| | |
|---|---|
| `module list [search] [--remote]` | those of your workspace and of your git host side by side, like `ln list`: one row each, name, where it is (*here + GitLab*, *here only*, *GitLab only*) and version; `--remote` only the host, `--offline` only the workspace (`module show` has the rest; `--json` everything) |
| `module show <name\|location> [--tab summary\|requires\|files\|usedby\|graph]` | versions, what it requires and offers, and which lines use it; `--tab graph [--tree] [--no-metamodels]` draws what it requires (only for one of your workspace) |
| `module new [name] [--requires a,b]` | make one in your workspace, needing the modules and metamodels you name. In the window, `module new` alone guides you |
| `get <name> [--line\|--module\|--metamodel]`, `get gitlab:group/project \| github:owner/repo` | get one of the host to change it, by name (`get map-viewer-component`) or by location. A name that is not a line is looked for in your workspace and then on the git host, even one with no version published yet; when a line, a module or a metamodel share it, `get` says so and `--line`, `--module` or `--metamodel` says which. One already in your workspace is not cloned again: it is updated (one made here has nothing to update it from) |
| `check [name]` | check it on its own, as the registry does before publishing |
| `module publish [name] [--bump patch\|minor\|major] [--to group-or-owner] [--dry-run]` | check, raise the version, and publish it as a tag `vX.Y.Z` |
| `publish [name]`, `publish --all --to <group or owner>` | the same for the module or metamodel you are in or name (when a module and a metamodel share the name, it says to use `module publish` or `metamodel publish`); `--all` publishes every module and metamodel of the workspace |

`metamodel …` is the same list. A package is used from a line by its location, `gitlab:group/project` or `github:owner/repo`;
`--remote` shows what is on the host.

### On the server

`admin reconcile spls|products`, `admin namespaces`, `product logs`, `product pipeline`, `product changes`, `product deployment`, `product rollback`; they need you signed in and say so when you are not.

## Scripts and CI

- `--json` prints data instead of text (`status`, `check`, `module list`, `doctor`…); `--offline` says no server for one command (`LINEA_MODE=offline` for the whole run). The line that says where a command of the server worked goes to stderr.
- The exit code is `0` when it worked, `1` when it did not or a check found problems, `2` when the command was used wrong.
- Normal output goes to stdout, errors and notes to stderr.
- A command gives the same result in a shell as in the window (`linea ln list` and `ln list`). What only moves or draws the window differs: `cd`, `clear` and `exit` are refused in a shell (exit code 2, saying what to do there), `help` leaves them out; `view` prints the file instead of the code panel; `show`, `fm show` and the graphs print their text instead of a panel; `ln new`, `product new`, `module new` and `metamodel new` with no name ask for one instead of the guide; and a command that leaves you in a folder (`get`, `ln new`) says `cd <folder>` first.

```bash
linea --json check || exit 1
linea module publish --bump patch --to my-group
```

## Worth knowing

- **`push` never touches the default branch** unless you say `--direct`: it makes a branch and a merge/pull request. What does not
  check out is not sent (`--no-check` overrides it).
- **`generate` is local.** It writes into the product's folder and bumps its version; `push` sends it. `generate --remote` is the one
  that runs on LINEA, from what LINEA has: push first. `--preview` and `--zip` refuse to write into a workspace or line folder.
- **Deleting is local too.** `ln delete`, `product delete`, `module delete` and `metamodel delete` remove the folder from this machine
  (only with `--yes`; without it they say what would go and exit 1) and say that LINEA still has its copy.
  The feature model of a line made of modules is composed from its modules: it is read-only. Change the file of a plain line with `open fm`.
- **Not committed by the CLI**: `.linea/origin.json` (where a copy came from), `.linea/composed-model.uvl` (a cache) and the
  `.code-workspace` file are kept out of the repositories through `.git/info/exclude`.

## Product spec file

`product new --from <file>` reads a JSON spec:

```json
{
  "basicData": { "name": "MyProduct", "version": "0.0.0", "languages": ["en"], "SRID": "4326" },
  "dataModel": { "cells": [] },
  "features":  ["Foo", "Bar"],
  "statics":   []
}
```

Names allow `[a-zA-Z0-9_.-]`, versions must be `x.y.z`, and the selection is validated against the line's feature model.

## The window

`linea` on its own opens it. It starts with a panel that says where you are (the line, product or package of the folder, its branch and
what is waiting to be pushed) and the few commands worth running *there*: outside a line it offers `ln list`, `get` and `ln new`; inside
one with changes, `push` comes first; inside a product, `open`, `product show`, `check`. The same suggestions order the menu and the top
of `help`.

Commands are plain text (`get gis-apps`, `ln list`); a leading `/` is optional. Start typing and the menu follows the first word,
with the suggested commands first and what each does *right now*; `/` on its own shows the whole menu.

| | |
|---|---|
| Tab, Enter | complete the highlighted suggestion (Enter runs the line once it is a whole command) |
| ↑ / ↓ | move through the menu; recall earlier commands when there is none |
| `?`, Ctrl+K | the keyboard shortcuts, in a panel |
| Esc | close the menu; a second Esc clears the line |
| Ctrl+U, Ctrl+W | clear the line, delete the last word |
| Ctrl+R | search the commands you typed before (kept in `~/.linea/history`, never one with a token or password) |
| `-` | the flags of the command, then the ones every command takes (`--json`, `--offline` where it works on this machine, `--help`), and the values of a flag that has a few (`--kind `) |
| Ctrl+L | clear the screen |
| Ctrl+C | quit |

The line under the prompt shows the line or product you are in, its branch, `●n` changes, `↑n` to push, `↓n` to get, and which side
commands act on.

### Creating things, guided

In the window, `ln new`, `module new` and `metamodel new` with **no name** open a short wizard: the kind of line (modular, project or
plain, as in the web interface), the name, what it is made of or needs (a checklist you filter by typing; **Tab** chooses, and the
dependency graph is redrawn as you choose), and a review that ends in the command it runs, so the next one can be typed:

```
ln new gis --kind modular --modules auth,maps
```

## Syntax highlighting

`view <file>` and the code panel colour files by their name: JavaScript/TypeScript, JSON, Java, HTML (also Vue and XML), CSS/SCSS,
shell, Python and Markdown by tree-sitter grammars (the ones in `assets/tree-sitter`, plus those of OpenTUI); **UVL**, **Langium**,
YAML, SQL, Dockerfile, INI/TOML by rules of their own; anything else gets strings, numbers and comments. The colours follow the theme
(`config theme`). A diff in the code panel is coloured as a diff.

## Renamed in 0.2

One way to do each thing. The old names answer with where they went.

| Was | Is now |
|---|---|
| `browse`, `web`, `repo`, `reveal`, `copy`, `terminal` | `open --web`, `--repo`, `--folder`, `--path`, `--terminal` |
| `server <url>` | `config server <url>` |
| `publish <group>` | `publish --all --to <group>` |
| `fm metric <name>`, `fm edit` | `fm analyze --metric <name>`, `open fm` |
| `reconcile …`, `namespaces` | `admin reconcile …`, `admin namespaces` |
| `spl …`, `line …` | `ln …` |
| `ln check`, `ln open`, `ln get`, `ln push`, `ln status`, `product check`, `product open`, `product generate`, `product push`, `product status`, `module open`, `metamodel open` | `check`, `open`, `get`, `push`, `status`, `generate` (they take the name, or act on where you are) |
| `module get`, `metamodel get`, `module check`, `metamodel check` | `get <name>` (`--module`/`--metamodel` if names repeat), `check <name>` |
| `ln add`, `ln remove`, `ln update` | `add`, `remove`, `update` (in the line you are in) |
| `ln graph`, `module graph`, `metamodel graph` | `ln show --tab graph`, `module show <name> --tab graph`, `metamodel show <name> --tab graph` |
| `line modules`, `product models`, `product conflicts` | `ln show`, `product show` |
| `product update <product> <spec.json>` | `product features` |
| `clone`, `pull`, `link`, `module clone`, `metamodel clone`, `profile`, `online`, `offline` | `get`, `get`, `push`, `get`, `get`, `remote`, `mode server`, `mode offline` |

`<command> --help` explains any command (before it asks you to sign in); a mistyped command, verb or flag says the nearest one.

## Where the logic lives

The CLI reads what you typed, runs one operation of a library, and says the result in words. It does not decide anything about lines,
products or git itself:

| | In | What |
|---|---|---|
| lines, products, modules and metamodels as folders: create, check, derive, resolve; versions and feature selection; `findContext` (where a folder stands); `.linea/origin.json` | `linea-core` (`@lbdudc/linea-core/workspace`) | the workspace; it needs a metamodel engine, which this program gives it (bango) in `src/core/workspace.ts` |
| Metamodels and their models | `bango` | through linea-core |
| git: clone, pull, push with a merge request, upload a folder as a line, state of a checkout, where checkouts are, getting a package of the host, the credential-helper protocol | `linea-git` (`checkout`) | git itself, and the host's API |
| What is of a terminal program: the grammar and flags, the window, what to suggest, which credential helper git is given (this program), where the token is kept, and the words | `linea-cli` | |

## Development

```bash
bun run dev          # the window from source
bun run typecheck
bun test             # ~220 tests: the commands, real git against bare repositories, the git host in memory
bun run build        # dist/index.js, what `linea` runs
```

The tests that touch git run the real `git`; the LOCAL ones stub `fetch` to throw, so a stray network call fails them.
`@lbdudc/linea-git/testing` serves an in-memory GitLab and GitHub that also speak git over HTTP, which is what the dev stack
(`apps/server/dev`) uses, so `get` and `push` can be tried against it without a real host.
