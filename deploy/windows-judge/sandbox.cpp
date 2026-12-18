#define _WIN32_WINNT 0x0A00
#define _UNICODE
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <userenv.h>
#include <gdiplus.h>
#include <string>
#include <vector>
#include <cstdio>
#include <algorithm>

using std::wstring;
static void require(bool ok, const char *stage) {
    if (!ok) {
        fprintf(stderr, "Sandbox: %s (%lu)\n", stage, GetLastError());
        ExitProcess(240);
    }
}
static void grant(HANDLE obj, PSID sid, DWORD access) {
    PACL oldAcl = nullptr, acl = nullptr;
    PSECURITY_DESCRIPTOR desc = nullptr;
    require(GetSecurityInfo(obj, SE_WINDOW_OBJECT, DACL_SECURITY_INFORMATION,
        nullptr,nullptr,&oldAcl,nullptr,&desc)==ERROR_SUCCESS, "read desktop permissions");
    EXPLICIT_ACCESSW entry{};
    entry.grfAccessPermissions = access;
    entry.grfAccessMode = GRANT_ACCESS;
    entry.Trustee.TrusteeForm = TRUSTEE_IS_SID;
    entry.Trustee.ptstrName = (LPWSTR)sid;
    require(SetEntriesInAclW(1,&entry,oldAcl,&acl)==ERROR_SUCCESS, "desktop ACL");
    require(SetSecurityInfo(obj, SE_WINDOW_OBJECT, DACL_SECURITY_INFORMATION,
        nullptr,nullptr,acl,nullptr)==ERROR_SUCCESS, "apply desktop permissions");
    LocalFree(acl);
    LocalFree(desc);
}
struct Shot { HDESK desk; DWORD pid; HWND window; };
static BOOL CALLBACK findWindow(HWND window, LPARAM arg) {
    auto &s = *(Shot*)arg;
    DWORD pid = 0;
    GetWindowThreadProcessId(window,&pid);
    RECT rect{};
    if (pid == s.pid && IsWindowVisible(window) && GetClientRect(window,&rect)
        && rect.right >= 10 && rect.bottom >= 10 && rect.right <= 4096 && rect.bottom <= 4096) {
        s.window = window;
        return FALSE;
    }
    return TRUE;
}
static DWORD WINAPI capture(void *param) {
    auto &s = *(Shot*)param;
    if (!SetThreadDesktop(s.desk)) return 1;
    Gdiplus::GdiplusStartupInput input;
    ULONG_PTR token;
    if (Gdiplus::GdiplusStartup(&token,&input,nullptr)!=Gdiplus::Ok) return 1;
    for (;;) {
        Sleep(100);
        s.window = nullptr;
        EnumDesktopWindows(s.desk,findWindow,(LPARAM)&s);
        if (!s.window) continue;
        Sleep(350);
        RECT rc{};
        if (!GetClientRect(s.window,&rc) || rc.right<10 || rc.bottom<10 ||
            rc.right>4096 || rc.bottom>4096) continue;
        HDC screen = GetDC(nullptr), dc = CreateCompatibleDC(screen);
        HBITMAP bitmap = CreateCompatibleBitmap(screen,rc.right,rc.bottom);
        HGDIOBJ old = SelectObject(dc,bitmap);
        BOOL ok = PrintWindow(s.window,dc,PW_CLIENTONLY | 2);
        SelectObject(dc,old);
        ReleaseDC(nullptr,screen);
        DeleteDC(dc);
        if (ok) {
            Gdiplus::Bitmap image(bitmap,nullptr);
            CLSID png{0x557cf406,0x1a04,0x11d3,{0x9a,0x73,0,0,0xf8,0x1e,0xf3,0x2e}};
            ok = image.Save(L"frame.tmp",&png,nullptr)==Gdiplus::Ok
                && MoveFileW(L"frame.tmp",L"capture.png");
        }
        DeleteObject(bitmap);
        if (ok) break;
    }
    Gdiplus::GdiplusShutdown(token);
    return 0;
}

int wmain(int argc, wchar_t **argv) {
    const bool compiler = (argc==2 && !wcscmp(argv[1],L"compiler-sid")) ||
        ((argc==5 && wstring(argv[1]).ends_with(L"\\javac.exe")) || (argc==6 && !wcscmp(argv[5],L"compile")));
    const wchar_t *profile=compiler ? L"SmartCourse.Compiler" : L"SmartCourse.Student";
    PSID package = nullptr;
    HRESULT hr = CreateAppContainerProfile(profile,L"SmartCourse Student",
        L"Java task",nullptr,0,&package);
    if (hr==HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS))
        hr=DeriveAppContainerSidFromAppContainerName(profile,&package);
    require(SUCCEEDED(hr), "package");
    if (argc==2) {
        LPWSTR text;
        require(ConvertSidToStringSidW(package,&text),"SID");
        wprintf(L"%ls\n",text);
        return 0;
    }
    require(argc==5 || (argc==6 && compiler),"arguments");
    HANDLE user, restricted;
    require(OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY|TOKEN_DUPLICATE|TOKEN_ASSIGN_PRIMARY,&user),"user token");
    require(CreateRestrictedToken(user,DISABLE_MAX_PRIVILEGE,0,nullptr,0,nullptr,0,nullptr,&restricted),
            "restricted token");
    BYTE buf[512];
    DWORD needed;
    require(GetTokenInformation(restricted,TokenUser,buf,sizeof(buf),&needed),"user SID");
    PSECURITY_DESCRIPTOR sd=nullptr;
    require(ConvertStringSecurityDescriptorToSecurityDescriptorW(
        L"D:(A;;GA;;;SY)(A;;GA;;;OW)S:(ML;;NW;;;LW)",SDDL_REVISION_1,&sd,nullptr),"desktop label");
    SECURITY_ATTRIBUTES sa{sizeof(sa),sd,FALSE};
    HWINSTA station = GetProcessWindowStation();
    HDESK original = GetThreadDesktop(GetCurrentThreadId());
    HDESK desk = CreateDesktopW(L"SmartCourse",nullptr,nullptr,0,GENERIC_ALL,&sa);
    require(desk!=nullptr,"desktop");
    wchar_t name[256];
    require(GetUserObjectInformationW(station,UOI_NAME,name,sizeof(name),&needed),"station name");
    wstring desktop = wstring(name)+L"\\SmartCourse";
    for (PSID sid : {((TOKEN_USER*)buf)->User.Sid,package}) {

        grant(desk,sid,GENERIC_READ | GENERIC_WRITE | DESKTOP_CREATEWINDOW | DESKTOP_CREATEMENU);
    }
    HANDLE job = CreateJobObjectW(nullptr,nullptr);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags=JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE|JOB_OBJECT_LIMIT_ACTIVE_PROCESS|
        JOB_OBJECT_LIMIT_JOB_MEMORY|JOB_OBJECT_LIMIT_PROCESS_TIME|JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
    limits.BasicLimitInformation.ActiveProcessLimit=1;
    limits.BasicLimitInformation.PerProcessUserTimeLimit.QuadPart=_wtoi64(argv[2])*10000;
    limits.JobMemoryLimit=_wtoi64(argv[3]);
    require(SetInformationJobObject(job,JobObjectExtendedLimitInformation,&limits,sizeof(limits)),"job limits");
    SECURITY_CAPABILITIES caps{};
    caps.AppContainerSid=package;
    STARTUPINFOEXW si{};
    si.StartupInfo.cb=sizeof(si);
    si.StartupInfo.lpDesktop=desktop.data();
    si.StartupInfo.dwFlags=STARTF_USESTDHANDLES;
    HANDLE handles[]={GetStdHandle(STD_INPUT_HANDLE),GetStdHandle(STD_OUTPUT_HANDLE),GetStdHandle(STD_ERROR_HANDLE)};
    si.StartupInfo.hStdInput=handles[0];
    si.StartupInfo.hStdOutput=handles[1];
    si.StartupInfo.hStdError=handles[2];
    SIZE_T bytes=0;
    InitializeProcThreadAttributeList(nullptr,2,0,&bytes);
    std::vector<BYTE> attrs(bytes);
    si.lpAttributeList=(LPPROC_THREAD_ATTRIBUTE_LIST)attrs.data();
    require(InitializeProcThreadAttributeList(si.lpAttributeList,2,0,&bytes),"attributes");
    require(UpdateProcThreadAttribute(si.lpAttributeList,0,PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
        &caps,sizeof(caps),nullptr,nullptr),"AppContainer");
    require(UpdateProcThreadAttribute(si.lpAttributeList,0,PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
        handles,sizeof(handles),nullptr,nullptr),"stdio");
    wstring wd=_wgetenv(L"SC_WORK");
    wstring jdk=_wgetenv(L"JAVA_HOME");
    wstring env;
    for (const auto &item: std::vector<wstring>{L"JAVA_HOME="+jdk,L"OPENBLAS_NUM_THREADS=1",L"OMP_NUM_THREADS=1",L"MPLCONFIGDIR="+wd+L"\\temp",L"LOCALAPPDATA="+wd+L"\\temp",
         L"Path="+jdk+L"\\bin;C:\\Windows\\System32",L"SystemRoot=C:\\Windows",
         L"TEMP="+wd+L"\\temp",L"TMP="+wd+L"\\temp",L"USERNAME=ScStudent",
         L"USERPROFILE="+wd+L"\\temp",L"windir=C:\\Windows"}) {
        env+=item; env+=L'\0';
    }
    PROCESS_INFORMATION pi{};
    wstring cmd=argv[4];
    require(CreateProcessAsUserW(restricted,argv[1],cmd.data(),nullptr,nullptr,TRUE,
        EXTENDED_STARTUPINFO_PRESENT|CREATE_UNICODE_ENVIRONMENT|CREATE_SUSPENDED|CREATE_NO_WINDOW,
        env.data(),wd.c_str(),&si.StartupInfo,&pi),"launch");
    if (!AssignProcessToJobObject(job,pi.hProcess)) {
        TerminateProcess(pi.hProcess,1);
        require(false,"assign");
    }
    HANDLE actual;
    DWORD isolated=0;
    require(OpenProcessToken(pi.hProcess,TOKEN_QUERY,&actual) &&
        GetTokenInformation(actual,TokenIsAppContainer,&isolated,sizeof(isolated),&needed) && isolated,"verify AppContainer");
    require(SwitchDesktop(desk),"activate desktop");
    require(ResumeThread(pi.hThread)!=DWORD(-1),"resume");
    Shot shot{desk,pi.dwProcessId,nullptr};
    HANDLE observer=nullptr;
    if (!compiler && wstring(argv[1]).ends_with(L"\\java.exe"))
        observer=CreateThread(nullptr,0,capture,&shot,0,nullptr);
    WaitForSingleObject(pi.hProcess,INFINITE);
    DWORD code;
    GetExitCodeProcess(pi.hProcess,&code);
    if (observer) WaitForSingleObject(observer,150);
    SwitchDesktop(original);
    ExitProcess(code);
}
