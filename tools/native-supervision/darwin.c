// Disposable negative control only. Run with a fresh private working directory.
#ifdef NDEBUG
#error This probe requires all validation checks
#endif
#include <errno.h>
#include <poll.h>
#include <fcntl.h>
#include <libproc.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/event.h>
#include <sys/stat.h>
#include <sys/sysctl.h>
#include <sys/wait.h>
#include <unistd.h>

static pid_t owned;
static void cleanup(void) {
    if (owned <= 0) return;
    int status;
    pid_t result;
    do { result = waitpid(owned, &status, WNOHANG); } while (result < 0 && errno == EINTR);
    if (result != 0) return;
    if (kill(owned, SIGKILL) != 0) return;
    do { result = waitpid(owned, &status, 0); } while (result < 0 && errno == EINTR);
    if (result == owned) fprintf(stderr, "fixture reaped on failure\n");
}
#define CHECK(expr) do { if (!(expr)) { fprintf(stderr, "failed line %d\n", __LINE__); exit(2); } } while (0)
static void watch(int queue, pid_t id) {
    struct kevent event;
    EV_SET(&event, id, EVFILT_PROC, EV_ADD | EV_ONESHOT, NOTE_EXIT, 0, NULL);
    CHECK(kevent(queue, &event, 1, NULL, 0, NULL) == 0);
}
static int exited(int queue, pid_t id, int seconds) {
    struct kevent event;
    struct timespec timeout = {seconds, 0};
    int n = kevent(queue, NULL, 0, &event, 1, &timeout);
    CHECK(n == 0 || (n == 1 && event.ident == (uintptr_t)id && (event.fflags & NOTE_EXIT)));
    return n;
}
static void birth(pid_t pid) {
    struct proc_bsdinfo info;
    CHECK(proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof info) == sizeof info);
    CHECK(info.pbi_pid == (unsigned)pid);
    printf("pid=%d birth=%llu.%06llu\n", pid, info.pbi_start_tvsec, info.pbi_start_tvusec);
}
int main(int argc, char **argv) {
    if (argc == 6) {
        alarm(10);
        int file = atoi(argv[1]), hidden = atoi(argv[2]), report = atoi(argv[3]), gate = atoi(argv[4]);
        char byte;
        CHECK(fcntl(hidden, F_GETFD) == -1);
        // Even with implicit inheritance disabled, same-user path access remains.
        CHECK(open("outside/control", O_WRONLY | O_NOFOLLOW) >= 0);
        pid_t child = fork();
        CHECK(child >= 0);
        if (child) {
            CHECK(write(report, &child, sizeof child) == sizeof child);
            return 0;
        }
        alarm(6);
        if (read(gate, &byte, 1) != 1) _exit(2);
        CHECK(write(file, "X", 1) == 1);
        _exit(0);
    }
    CHECK(argc == 1 && mkdir("inside", 0700) == 0 && mkdir("outside", 0700) == 0);
    int file = open("inside/data", O_CREAT | O_EXCL | O_RDWR, 0600);
    int hidden = open("outside/control", O_CREAT | O_EXCL | O_RDWR, 0600);
    int report[2], gate[2];
    CHECK(file >= 0 && hidden >= 0 && !pipe(report) && !pipe(gate));
    posix_spawnattr_t attr;
    posix_spawn_file_actions_t actions;
    CHECK(!posix_spawnattr_init(&attr) && !posix_spawn_file_actions_init(&actions));
    CHECK(!posix_spawnattr_setflags(&attr, POSIX_SPAWN_START_SUSPENDED | POSIX_SPAWN_CLOEXEC_DEFAULT));
    int fds[] = {file, hidden, report[1], gate[0]};
    char args[4][16];
    for (int i = 0; i < 4; ++i) {
        snprintf(args[i], sizeof args[i], "%d", fds[i]);
        if (i != 1) CHECK(!posix_spawn_file_actions_addinherit_np(&actions, fds[i]));
    }
    char *params[] = {argv[0], args[0], args[1], args[2], args[3], "fixture", NULL};
    char *env[] = {NULL};
    int queue = kqueue();
    char boot[128]; size_t size = sizeof boot;
    CHECK(queue >= 0 && !sysctlbyname("kern.bootsessionuuid", boot, &size, NULL, 0));
    pid_t root, child;
    int journal = open("claimed", O_CREAT | O_EXCL | O_WRONLY, 0600);
    CHECK(journal >= 0 && open("claimed", O_CREAT | O_EXCL | O_WRONLY, 0600) == -1 && errno == EEXIST);
    CHECK(dup2(journal, STDOUT_FILENO) >= 0 && !atexit(cleanup));
    CHECK(!posix_spawn(&root, argv[0], &actions, &attr, params, env));
    owned = root;
    close(report[1]); close(gate[0]);
    if (getenv("FIXTURE_FAIL_WATCH")) close(queue);
    watch(queue, root);
    if (getenv("FIXTURE_FAIL_SYNC")) close(journal);
    printf("boot=%s\n", boot); birth(root);
    CHECK(!fflush(stdout) && !fsync(journal));
    CHECK(!exited(queue, root, 0) && !kill(root, SIGCONT));
    struct pollfd ready = {report[0], POLLIN, 0};
    CHECK(poll(&ready, 1, 3000) == 1 && read(report[0], &child, sizeof child) == sizeof child);
    int status;
    CHECK(exited(queue, root, 3) && waitpid(root, &status, 0) == root && WIFEXITED(status) && !WEXITSTATUS(status));
    owned = 0;
    watch(queue, child); birth(child);
    CHECK(!exited(queue, child, 0));
    CHECK(!rename("inside/data", "outside/moved"));
    int replacement = open("inside/data", O_CREAT | O_EXCL | O_RDWR, 0600);
    CHECK(replacement >= 0 && write(gate[1], "S", 1) == 1 && exited(queue, child, 3));
    struct stat old, current;
    CHECK(!stat("outside/moved", &old) && !fstat(replacement, &current));
    CHECK(old.st_size == 1 && current.st_size == 0 && old.st_ino != current.st_ino);
    fprintf(stderr, "suspended=1 registeredBeforeResume=1 implicitFD=closed pathReopen=allowed rootExit=1 residual=1 descendantExit=1 movedBytes=1 replacementBytes=0 filesContained=false sealed=false\n");
    return 0;
}
