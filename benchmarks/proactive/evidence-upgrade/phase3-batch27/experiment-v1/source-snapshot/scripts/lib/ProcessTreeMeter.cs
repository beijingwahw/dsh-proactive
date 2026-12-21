using System;
using System.Text;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

// Trusted Windows benchmark host. Suspended launch prevents an unmeasured
// descendant from starting before job assignment. No breakaway permission.
public static class DshProcessTreeMeter {
  [StructLayout(LayoutKind.Sequential)] struct Security { public int length; public IntPtr descriptor; public int inherit; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct Startup {
    public int cb; public string reserved, desktop, title; public uint x,y,width,height,xChars,yChars,fill,flags; public short show,reservedSize; public IntPtr reservedBytes,input,output,error;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process,thread; public uint pid,tid; }
  [StructLayout(LayoutKind.Sequential)] struct Accounting { public long user,kernel,periodUser,periodKernel; public uint faults,total,active,terminated; }
  [StructLayout(LayoutKind.Sequential)] struct BasicLimits { public long processTime,jobTime; public uint flags; public UIntPtr minWorking,maxWorking; public uint active; public UIntPtr affinity; public uint priority,scheduling; }
  [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong readOps,writeOps,otherOps,readBytes,writeBytes,otherBytes; }
  [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits { public BasicLimits basic; public IoCounters io; public UIntPtr processMemory,jobMemory,peakProcessMemory,peakJobMemory; }
  [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr attributes,string name);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref ExtendedLimits data,uint size);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,out Accounting data,uint size,IntPtr returned);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
  [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool CreateProcessW(string app,StringBuilder command,IntPtr processAttributes,IntPtr threadAttributes,bool inherit,uint flags,IntPtr environment,string cwd,ref Startup startup,out ProcessInfo process);
  [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateFileW(string file,uint access,uint sharing,ref Security security,uint creation,uint flags,IntPtr template);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static void Check(bool value,string operation) { if(!value)throw new Win32Exception(Marshal.GetLastWin32Error(),operation); }
  static bool Valid(IntPtr handle) { return handle!=IntPtr.Zero&&handle!=new IntPtr(-1); }
  // Windows argv quoting, not cmd.exe/PowerShell source interpolation.
  static string Quote(string value) {
    if(value.IndexOf('\0')>=0)throw new ArgumentException("NUL argument");
    var b=new StringBuilder("\"");int slashes=0;
    foreach(char c in value){if(c=='\\'){slashes++;continue;}if(c=='"'){b.Append('\\',slashes*2+1);b.Append(c);}else{b.Append('\\',slashes);b.Append(c);}slashes=0;}
    b.Append('\\',slashes*2);b.Append('"');return b.ToString();
  }
  public sealed class Result {
    public string clock="QueryPerformanceCounter",scope="windows-job-tree-through-zero-active",termination="none";
    public long user100ns,kernel100ns,frequency;public string startTicks,endTicks;
    public uint totalProcesses,activeProcesses,rootPid,rootExitCode,peakActiveProcesses;
    public double cpuMs,wallMs;public bool suspendedBeforeAssignment=true,breakawayAllowed=false;
  }
  public static Result Run(string executable,string[] args,string cwd,string stdout,string stderr,double cpuBudget,double wallBudget,int pollMs,Action<uint> started) {
    if(!double.IsFinite(cpuBudget)||cpuBudget<=0||!double.IsFinite(wallBudget)||wallBudget<=0||pollMs<1||pollMs>100)throw new ArgumentException("Invalid process budget");
    IntPtr job=IntPtr.Zero,output=IntPtr.Zero,error=IntPtr.Zero,input=IntPtr.Zero;var pi=new ProcessInfo();bool assigned=false,finished=false;
    try {
      job=CreateJobObjectW(IntPtr.Zero,null);Check(Valid(job),"CreateJobObject");
      var limits=new ExtendedLimits();limits.basic.flags=0x2000;Check(SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf<ExtendedLimits>()),"Set kill-on-close");
      var security=new Security{length=Marshal.SizeOf<Security>(),inherit=1};
      output=CreateFileW(stdout,0x40000000,1,ref security,1,0x80,IntPtr.Zero);Check(Valid(output),"Create stdout");
      error=CreateFileW(stderr,0x40000000,1,ref security,1,0x80,IntPtr.Zero);Check(Valid(error),"Create stderr");
      input=CreateFileW("NUL",0x80000000,3,ref security,3,0x80,IntPtr.Zero);Check(Valid(input),"Open NUL stdin");
      var si=new Startup{cb=Marshal.SizeOf<Startup>(),flags=0x100,input=input,output=output,error=error};
      var command=new StringBuilder(Quote(executable));foreach(string arg in args)command.Append(' ').Append(Quote(arg));
      long start=Stopwatch.GetTimestamp();
      Check(CreateProcessW(executable,command,IntPtr.Zero,IntPtr.Zero,true,0x08000004,IntPtr.Zero,cwd,ref si,out pi),"Create suspended worker");
      Check(AssignProcessToJobObject(job,pi.process),"Assign suspended worker");assigned=true;
      started(pi.pid);Check(ResumeThread(pi.thread)!=uint.MaxValue,"Resume worker");
      var result=new Result{rootPid=pi.pid,startTicks=start.ToString(),frequency=Stopwatch.Frequency};Accounting a;long end;
      for(;;){
        Check(QueryInformationJobObject(job,1,out a,(uint)Marshal.SizeOf<Accounting>(),IntPtr.Zero),"Read job accounting");end=Stopwatch.GetTimestamp();
        result.peakActiveProcesses=Math.Max(result.peakActiveProcesses,a.active);
        if(a.active==0)break;
        double cpu=(a.user+a.kernel)/10000.0,wall=(end-start)*1000.0/Stopwatch.Frequency;
        if(result.termination=="none"&&(cpu>cpuBudget||wall>wallBudget)){
          result.termination=cpu>cpuBudget?"cpu-budget":"wall-budget";Check(TerminateJobObject(job,137),"Terminate over-budget job");
        }
        Thread.Sleep(pollMs);
      }
      Check(WaitForSingleObject(pi.process,5000)==0,"Wait root exit");Check(GetExitCodeProcess(pi.process,out result.rootExitCode),"Read root exit code");
      result.endTicks=end.ToString();result.user100ns=a.user;result.kernel100ns=a.kernel;result.totalProcesses=a.total;result.activeProcesses=a.active;
      result.cpuMs=(a.user+a.kernel)/10000.0;result.wallMs=(end-start)*1000.0/Stopwatch.Frequency;finished=true;return result;
    } finally {
      if(!finished&&Valid(pi.process)){if(assigned)TerminateJobObject(job,137);else TerminateProcess(pi.process,137);WaitForSingleObject(pi.process,5000);}
      foreach(IntPtr h in new[]{pi.thread,pi.process,job,input,error,output})if(Valid(h))CloseHandle(h);
    }
  }
}
