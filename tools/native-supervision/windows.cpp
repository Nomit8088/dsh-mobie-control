// Windows 10+ SDK. cl /std:c++17 /EHsc windows.cpp advapi32.lib userenv.lib
// Run only in a fresh disposable directory. No persistent profile or ACL changes.
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <aclapi.h>
#include <userenv.h>
#include <cstdio>
#include <string>
#include <vector>

static void check(bool ok) {
    if (!ok) { fwprintf(stderr, L"unknown error=%lu retain lock\n", GetLastError()); ExitProcess(2); }
}
static void inspectPath(const wchar_t* name) {
    HANDLE h = CreateFileW(name, READ_CONTROL | FILE_READ_ATTRIBUTES, 0, nullptr, OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS, nullptr);
    check(h != INVALID_HANDLE_VALUE);
    FILE_ATTRIBUTE_TAG_INFO tag{};
    check(GetFileInformationByHandleEx(h, FileAttributeTagInfo, &tag, sizeof tag));
    PACL acl = nullptr; PSECURITY_DESCRIPTOR sd = nullptr;
    check(GetSecurityInfo(h, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, nullptr, nullptr, &acl, nullptr, &sd) == ERROR_SUCCESS && acl);
    wprintf(L"DACL entries=%u tag=%lx junction=%d\n", acl->AceCount, tag.ReparseTag, tag.ReparseTag == IO_REPARSE_TAG_MOUNT_POINT);
    check(!(tag.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT));
    LocalFree(sd); CloseHandle(h);
}
static std::wstring command(const wchar_t* role) {
    wchar_t exe[MAX_PATH]; DWORD n = GetModuleFileNameW(nullptr, exe, MAX_PATH);
    check(n && n < MAX_PATH);
    return std::wstring(L"\"") + exe + L"\" " + role;
}
int wmain(int argc, wchar_t** argv) {
    if (argc == 2 && !wcscmp(argv[1], L"writer")) {
        HANDLE f = CreateFileW(L"writer.tmp", GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
        check(f != INVALID_HANDLE_VALUE); Sleep(600); DWORD n;
        check(WriteFile(f, "X", 1, &n, nullptr) && n == 1); CloseHandle(f); return 0;
    }
    if (argc == 3 && !wcscmp(argv[1], L"root")) {
        HANDLE inherited = reinterpret_cast<HANDLE>(_wcstoui64(argv[2], nullptr, 10));
        DWORD flags; check(!GetHandleInformation(inherited, &flags));
        STARTUPINFOW si{}; si.cb = sizeof si; PROCESS_INFORMATION child{};
        auto cmd = command(L"writer");
        check(CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &si, &child));
        CloseHandle(child.hThread); CloseHandle(child.hProcess); return 0;
    }
    const bool sandbox = argc == 2 && !wcscmp(argv[1], L"container");
    check(argc == 1 || sandbox);
    inspectPath(L".");
    if (GetFileAttributesW(L"candidate") != INVALID_FILE_ATTRIBUTES) inspectPath(L"candidate");
    HANDLE token, restricted;
    check(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_ASSIGN_PRIMARY, &token));
    check(CreateRestrictedToken(token, DISABLE_MAX_PRIVILEGE, 0, nullptr, 0, nullptr, 0, nullptr, &restricted));
    DWORD container, size;
    check(GetTokenInformation(restricted, TokenIsAppContainer, &container, sizeof container, &size));
    PSID sid = nullptr;
    check(SUCCEEDED(DeriveAppContainerSidFromAppContainerName(L"Cetus.X10.Fixture", &sid)));
    wprintf(L"restricted token appContainer=%lu derivedSid=%d\n", container, IsValidSid(sid));
    SECURITY_ATTRIBUTES security{sizeof security, nullptr, TRUE};
    HANDLE marker = CreateEventW(&security, TRUE, FALSE, nullptr); check(marker != nullptr);
    HANDLE job = CreateJobObjectW(nullptr, nullptr); check(job != nullptr);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    check(SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof limits));
    check(QueryInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof limits, nullptr));
    DWORD flags = limits.BasicLimitInformation.LimitFlags;
    check((flags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) && !(flags & (JOB_OBJECT_LIMIT_BREAKAWAY_OK | JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK)));
    HANDLE journal = CreateFileW(L"claimed", GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    check(journal != INVALID_HANDLE_VALUE); // A restart cannot overwrite or resume by PID.
    STARTUPINFOEXW si{}; si.StartupInfo.cb = sizeof si; PROCESS_INFORMATION pi{};
    SECURITY_CAPABILITIES caps{}; caps.AppContainerSid = sid;
    SIZE_T bytes = 0;
    DWORD attributes = sandbox ? 2 : 1;
    InitializeProcThreadAttributeList(nullptr, attributes, 0, &bytes);
    std::vector<BYTE> buffer(bytes);
    si.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(buffer.data());
    check(InitializeProcThreadAttributeList(si.lpAttributeList, attributes, 0, &bytes));
    // Join at creation, closing the supervisor-death gap before an explicit assignment.
    check(UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST,
        &job, sizeof job, nullptr, nullptr));
    if (sandbox) check(UpdateProcThreadAttribute(si.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
        &caps, sizeof caps, nullptr, nullptr));
    auto cmd = command(L"root ") + std::to_wstring(reinterpret_cast<ULONG_PTR>(marker));
    check(CreateProcessAsUserW(restricted, nullptr, cmd.data(), nullptr, nullptr, FALSE,
        CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT, nullptr, nullptr, &si.StartupInfo, &pi));
    DeleteProcThreadAttributeList(si.lpAttributeList); FreeSid(sid);
    FILETIME birth, end, kernel, user; BOOL member;
    check(IsProcessInJob(pi.hProcess, job, &member) && member);
    check(GetProcessTimes(pi.hProcess, &birth, &end, &kernel, &user));
    DWORD n;
    check(WriteFile(journal, &birth, sizeof birth, &n, nullptr) && n == sizeof birth && FlushFileBuffers(journal));
    check(ResumeThread(pi.hThread) == 1);
    check(WaitForSingleObject(pi.hProcess, 3000) == WAIT_OBJECT_0);
    DWORD code; check(GetExitCodeProcess(pi.hProcess, &code) && !code);
    for (int i = 0; i < 100; ++i) {
        JOBOBJECT_BASIC_ACCOUNTING_INFORMATION counts{};
        check(QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &counts, sizeof counts, nullptr));
        wprintf(L"root exited active=%lu total=%lu pending=unknown filesContained=unknown retain lock\n", counts.ActiveProcesses, counts.TotalProcesses);
        if (!counts.ActiveProcesses) {
            check(counts.TotalProcesses == 2);
            WIN32_FILE_ATTRIBUTE_DATA data{};
            check(GetFileAttributesExW(L"writer.tmp", GetFileExInfoStandard, &data) && data.nFileSizeLow == 1);
            return 0;
        }
        Sleep(30);
    }
    check(false);
}
