# sessionhub: the one entry point for installs, checks, tests and builds.
# CI calls these targets and nothing else. Run `make` for the list.

PNPM    ?= pnpm
DESKTOP := $(PNPM) --filter @sessionhub/desktop exec
BIN_DIR ?= $(HOME)/.local/bin

.DEFAULT_GOAL := help

ifeq ($(shell node -p process.platform),linux)
REAPER := packages/daemon/out/session-reaper
deps test test-session-programs e2e coverage link-cli: $(REAPER)
build dev: apps/desktop/out/session-reaper

$(REAPER): packages/daemon/src/pty/session-reaper.c
	mkdir -p $(@D)
	$(CC) -O2 -Wall -Wextra -o $@ $<

apps/desktop/out/session-reaper: $(REAPER)
	mkdir -p $(@D)
	cp $< $@
endif

.PHONY: help
help: ## List the targets.
	@grep -hE '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-12s %s\n", $$1, $$2}'

.PHONY: deps
deps: ## Install the dependencies from the lockfile.
	$(PNPM) install --frozen-lockfile

# pnpm rewrites this file on each install, so it is older than the lockfile when the
# dependencies are missing or out of date.
node_modules/.modules.yaml: pnpm-lock.yaml
	$(PNPM) install --frozen-lockfile

.PHONY: lint
lint: ## Run ESLint and check the formatting.
	$(PNPM) exec eslint .
	$(PNPM) exec prettier --check .

.PHONY: lint-promises
# Type-aware ESLint over the workspace passes Node's 2 GiB default heap limit on macOS.
lint-promises: export NODE_OPTIONS := --max-old-space-size=4096 $(NODE_OPTIONS)
lint-promises: ## Find promises that nothing awaits or catches (ESLint with type information).
	$(PNPM) exec eslint --config eslint.promises.config.js .

.PHONY: shellcheck
shellcheck: ## Check the shell scripts with ShellCheck.
	shellcheck apps/desktop/build/bin/sessionhub scripts/*.sh

.PHONY: format
format: ## Format every file with Prettier.
	$(PNPM) exec prettier --write .

.PHONY: typecheck
typecheck: ## Type-check every package and the end-to-end tests.
	$(PNPM) -r typecheck
	$(PNPM) exec tsc -p test

.PHONY: test
test: ## Run the tests of every package, or one part of them with SHARD=1/3.
	$(PNPM) exec vitest run $(if $(SHARD),--shard=$(SHARD))

.PHONY: test-session-programs
test-session-programs: ## Check process identity, detached server cleanup and isolation between sessions.
	$(PNPM) exec vitest run --reporter=verbose packages/daemon/src/pty/session-programs.native.test.ts
	$(PNPM) exec vitest run --reporter=verbose --hideSkippedTests packages/daemon/test/session-lifecycle.test.ts -t "frees a (detached )?server port|stops a detached child with a filtered environment|keeps interactive job control"

.PHONY: test-concurrent-exits
test-concurrent-exits: ## Close 20,000 terminals in groups of ten on Windows.
	node packages/daemon/test/concurrent-exits.mjs

.PHONY: e2e
e2e: ## Run the end-to-end flows against a real daemon process.
	$(PNPM) test:e2e

.PHONY: e2e-app
e2e-app: build ## Build the app and run its smoke tests (Playwright) against a test daemon.
	scripts/dev-sandbox.sh --check
	$(PNPM) --filter @sessionhub/desktop e2e

.PHONY: coverage
coverage: ## Run the tests with coverage, and write coverage/lcov.info.
	$(PNPM) exec vitest run --coverage

.PHONY: build
build: ## Build the desktop app into apps/desktop/out.
	$(DESKTOP) electron-vite build

.PHONY: check
check: lint lint-promises typecheck test build ## Run everything that CI runs.

.PHONY: punctuation-model
punctuation-model: ## Download the punctuation model that the app ships, when it is missing.
	scripts/fetch-punctuation-model.sh

# The electron package has no install script, and electron-vite fails with "Electron
# uninstall" when the binary is missing.
.PHONY: electron
electron: node_modules/.modules.yaml ## Download the Electron binary, when it is missing.
	$(DESKTOP) install-electron

.PHONY: dev
dev: node_modules/.modules.yaml electron punctuation-model ## Run the desktop app with hot reload.
	scripts/dev-sandbox.sh --check
	scripts/dev-launcher.sh --refresh
	cd apps/desktop && exec node src/main/start-source.ts dev

.PHONY: storybook
storybook: node_modules/.modules.yaml ## Start Storybook for this worktree, or reuse it, and print its link (STORY=<id> links one story).
	node scripts/storybook.ts $(if $(STORY),--story $(STORY))

.PHONY: storybook-stop
storybook-stop: ## Stop the Storybook of this worktree.
	node scripts/storybook.ts --stop

.PHONY: start
start: node_modules/.modules.yaml electron build punctuation-model ## Build the desktop app and run it.
	scripts/dev-sandbox.sh --check
	scripts/dev-launcher.sh --refresh
	cd apps/desktop && exec node src/main/start-source.ts

.PHONY: dev-launcher
dev-launcher: ## Show the sessionhub icon for a source run (writes to ~/.local/share).
	scripts/dev-launcher.sh

.PHONY: dev-sandbox
dev-sandbox: ## Let the Electron of a checkout use its sandbox on Ubuntu 24.04 and later (asks for sudo).
	scripts/dev-sandbox.sh

.PHONY: dist
dist: build punctuation-model ## Package the app for this system into apps/desktop/dist.
	$(DESKTOP) electron-builder --publish never

.PHONY: link-cli
link-cli: ## Put the sessionhub command in BIN_DIR (default ~/.local/bin).
	mkdir -p $(BIN_DIR)
	ln -sf $(CURDIR)/packages/cli/bin/sessionhub.js $(BIN_DIR)/sessionhub
