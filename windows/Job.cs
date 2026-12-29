using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Pinbase {
    // Everything in it ends together with this app, however the app ends: Windows closes the only handle then.
    // What a process in here starts belongs to it as well.
    sealed class Job:IDisposable {
        const int ExtendedLimits=9;
        const uint KillOnClose=0x2000;
        [StructLayout(LayoutKind.Sequential)]
        struct Limits {
            public long ProcessTime,JobTime;
            public uint Flags;
            public UIntPtr MinimumSet,MaximumSet;
            public uint Processes;
            public UIntPtr Affinity;
            public uint Priority,Scheduling;
            public ulong Reads,Writes,Others,ReadBytes,WriteBytes,OtherBytes;
            public UIntPtr ProcessMemory,JobMemory,PeakProcess,PeakJob;
        }
        sealed class Handle:SafeHandleZeroOrMinusOneIsInvalid {
            Handle():base(true) {}
            [DllImport("kernel32.dll")]
            static extern bool CloseHandle(IntPtr handle);
            protected override bool ReleaseHandle() { return CloseHandle(handle); }
        }
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
        static extern Handle CreateJobObject(IntPtr security,string name);
        [DllImport("kernel32.dll",SetLastError=true)]
        static extern bool SetInformationJobObject(Handle job,int kind,ref Limits limits,int size);
        [DllImport("kernel32.dll",SetLastError=true)]
        static extern bool AssignProcessToJobObject(Handle job,IntPtr process);
        readonly Handle job;
        internal Job() {
            job=CreateJobObject(IntPtr.Zero,null);
            if(job.IsInvalid) throw new Win32Exception();
            var limits=new Limits {Flags=KillOnClose};
            if(!SetInformationJobObject(job,ExtendedLimits,ref limits,Marshal.SizeOf(typeof(Limits)))) throw new Win32Exception();
        }
        internal void Add(IntPtr process) {
            if(!AssignProcessToJobObject(job,process)) throw new Win32Exception();
        }
        public void Dispose() { job.Dispose(); }
    }

    // Runs one program with the streams of this process and ends with its exit code. Everything the program has started
    // ends with it or with this process, also what has no living parent any more.
    static class Starter {
        internal const string Argument="--run";
        [StructLayout(LayoutKind.Sequential)]
        struct Startup {
            public int Size;
            public IntPtr Reserved,Desktop,Title;
            public int X,Y,Width,Height,Columns,Rows,Fill,Flags;
            public short Show,ReservedSize;
            public IntPtr ReservedBytes,Input,Output,Error;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct Started { public IntPtr Process,Thread;public int ProcessId,ThreadId; }
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
        static extern bool CreateProcess(string program,StringBuilder line,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,
            IntPtr environment,string folder,ref Startup startup,out Started started);
        [DllImport("kernel32.dll")]
        static extern IntPtr GetStdHandle(int which);
        [DllImport("kernel32.dll")]
        static extern uint ResumeThread(IntPtr thread);
        [DllImport("kernel32.dll")]
        static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
        [DllImport("kernel32.dll")]
        static extern bool GetExitCodeProcess(IntPtr process,out uint code);
        [DllImport("kernel32.dll")]
        static extern bool TerminateProcess(IntPtr process,uint code);
        // What follows the argument is passed on as it is.
        internal static int Run(string line) {
            line=line.Substring(line[0]=='"' ? line.IndexOf('"',1)+1 : line.IndexOf(' ')).TrimStart().Substring(Argument.Length).TrimStart();
            const int UseShow=1,UseStreams=0x100;
            const uint Suspended=4,NoWindow=0x8000000;
            var startup=new Startup {Flags=UseShow|UseStreams,Input=GetStdHandle(-10),Output=GetStdHandle(-11),Error=GetStdHandle(-12)};
            startup.Size=Marshal.SizeOf(startup);
            Started started;
            using(var job=new Job()) {
                if(!CreateProcess(null,new StringBuilder(line),IntPtr.Zero,IntPtr.Zero,true,Suspended|NoWindow,IntPtr.Zero,null,ref startup,out started)) throw new Win32Exception();
                try { job.Add(started.Process); } catch { TerminateProcess(started.Process,1);throw; }
                // Only now can it start anything itself.
                ResumeThread(started.Thread);
                WaitForSingleObject(started.Process,0xFFFFFFFF);
                uint code;
                GetExitCodeProcess(started.Process,out code);
                return unchecked((int)code);
            }
        }
    }
}
