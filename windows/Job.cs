using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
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
        internal void Add(Process process) {
            if(!AssignProcessToJobObject(job,process.Handle)) throw new Win32Exception();
        }
        public void Dispose() { job.Dispose(); }
    }
}
