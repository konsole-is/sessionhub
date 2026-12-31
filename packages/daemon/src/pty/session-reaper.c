#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <unistd.h>

static void fail(const char *what) {
    perror(what);
    _exit(127);
}

// The daemon can read the shell's status in /proc without consuming PTY output.
// A detached grandchild can outlive the shell and keep waitpid busy indefinitely.
static void report(const char *state, int value) {
    char name[16];
    snprintf(name, sizeof(name), "%s:%d", state, value);
    if (prctl(PR_SET_NAME, name) < 0) fail("PR_SET_NAME");
}

int main(int argc, char **argv) {
    if (argc < 2) return 127;
    if (prctl(PR_SET_CHILD_SUBREAPER, 1) < 0) fail("PR_SET_CHILD_SUBREAPER");

    sigset_t signals, previous;
    sigemptyset(&signals);
    sigaddset(&signals, SIGCHLD);
    sigaddset(&signals, SIGHUP);
    sigaddset(&signals, SIGUSR1);
    if (sigprocmask(SIG_BLOCK, &signals, &previous) < 0) fail("sigprocmask");

    // The daemon can stop the terminal as soon as the shell prints its prompt.
    // Let the shell run only after the daemon can read its PID in /proc.
    int ready[2];
    if (pipe(ready) < 0) fail("pipe");
    pid_t shell = fork();
    if (shell < 0) fail("fork");
    if (shell == 0) {
        close(ready[1]);
        char byte;
        if (read(ready[0], &byte, 1) != 1) _exit(127);
        close(ready[0]);

        // Interactive shells need their own foreground group for job control.
        signal(SIGTTOU, SIG_IGN);
        if (setpgid(0, 0) || tcsetpgrp(STDIN_FILENO, getpid())) fail("foreground group");
        signal(SIGTTOU, SIG_DFL);
        sigprocmask(SIG_SETMASK, &previous, NULL);
        execvp(argv[1], argv + 1);
        fail(argv[1]);
    }

    report("shell", shell);
    // The worktree check can count the reaper as a process using the checkout.
    if (chdir("/") != 0) perror("chdir");
    close(ready[0]);
    if (write(ready[1], "1", 1) != 1) fail("write");
    close(ready[1]);

    int result = 0;
    for (;;) {
        int status;
        pid_t child = waitpid(-1, &status, WNOHANG);
        if (child < 0) {
            if (errno == ECHILD) return result;
            if (errno == EINTR) continue;
            fail("waitpid");
        }
        if (child == 0) {
            int sig;
            if (sigwait(&signals, &sig)) continue;
            // Keep the subreaper alive even on forced closure. Until waitpid
            // reaps the shell the kernel cannot reuse its PID.
            if (shell > 0 && sig != SIGCHLD)
                kill(shell, sig == SIGHUP ? SIGHUP : SIGKILL);
        } else if (child == shell) {
            shell = 0;
            result = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
            report("exit", result);
            ioctl(STDIN_FILENO, TIOCNOTTY);
            close(STDIN_FILENO);
            close(STDOUT_FILENO);
            close(STDERR_FILENO);
        }
    }
}
