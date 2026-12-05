// SPDX-License-Identifier: Apache-2.0
#include <libproc.h>
#include <sys/proc_info.h>
#include <sys/stat.h>
#include <unistd.h>

// 0: no current-user process holds this exact rollout; 1: held; 2: unknown.
// The caller has already checked the enrolled chat identity and canonical path.
int main(int argc, char **argv) {
    struct stat info;
    if (argc != 2 || argv[1][0] != '/' || lstat(argv[1], &info) != 0 ||
        !S_ISREG(info.st_mode) || info.st_uid != getuid() || (info.st_mode & 0022))
        return 2;
    pid_t pid;
    int bytes = proc_listpidspath(PROC_UID_ONLY, getuid(), argv[1], 0, &pid, sizeof(pid));
    if (bytes < 0) return 2;
    return bytes == 0 ? 0 : 1;
}
