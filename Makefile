# sessionhub: the one entry point for installs, checks, tests and builds.
# CI calls these targets and nothing else. Run `make` for the list.

PNPM    ?= pnpm
DESKTOP := $(PNPM) --filter @sessionhub/desktop exec
BIN_DIR ?= $(HOME)/.local/bin

.DEFAULT_GOAL := help

.PHONY: help
help: ## List the targets.
	@grep -hE '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-12s %s\n", $$1, $$2}'

.PHONY: deps
deps: ## Install the dependencies from the lockfile.
	$(PNPM) install --frozen-lockfile

.PHONY: lint
lint: ## Run ESLint and check the formatting.
	$(PNPM) exec eslint .
	$(PNPM) exec prettier --check .

.PHONY: lint-promises
lint-promises: ## Find promises that nothing awaits or catches (ESLint with type information).
	$(PNPM) exec eslint --config eslint.promises.config.js .

.PHONY: shellcheck
shellcheck: ## Check the shell scripts with ShellCheck.
	shellcheck apps/desktop/build/bin/sessionhub scripts/*.sh

.PHONY: format
format: ## Format every file with Prettier.
	$(PNPM) exec prettier --write .

.PHONY: typecheck
typecheck: ## Type-check every package.
	$(PNPM) -r typecheck

.PHONY: test
test: ## Run the tests of every package.
	$(PNPM) exec vitest run

.PHONY: build
build: ## Build the desktop app into apps/desktop/out.
	$(DESKTOP) electron-vite build

.PHONY: check
check: lint lint-promises typecheck test build ## Run everything that CI runs.

.PHONY: dev
dev: ## Run the desktop app with hot reload.
	$(DESKTOP) electron-vite dev

.PHONY: start
start: build ## Build the desktop app and run it.
	$(DESKTOP) electron-vite preview

.PHONY: dist
dist: build ## Package the app for this system into apps/desktop/dist.
	$(DESKTOP) electron-builder --publish never

.PHONY: link-cli
link-cli: ## Put the sessionhub command in BIN_DIR (default ~/.local/bin).
	mkdir -p $(BIN_DIR)
	ln -sf $(CURDIR)/packages/cli/bin/sessionhub.js $(BIN_DIR)/sessionhub
