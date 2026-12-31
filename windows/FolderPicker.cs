using System;
using System.Runtime.InteropServices;

namespace Pinbase {
    // The folder window of Windows. FolderBrowserDialog of .NET Framework only shows the old tree.
    static class FolderPicker {
        [ComImport,Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class Dialog {}
        [ComImport,Guid("42f85136-db7e-439c-85f1-e4075d135fc8"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IFileDialog {
            [PreserveSig] int Show(IntPtr owner);
            void SetFileTypes(uint n,IntPtr specs);void SetFileTypeIndex(uint i);void GetFileTypeIndex(out uint i);
            void Advise(IntPtr events,out uint cookie);void Unadvise(uint cookie);
            void SetOptions(uint options);void GetOptions(out uint options);
            void SetDefaultFolder(IShellItem item);void SetFolder(IShellItem item);void GetFolder(out IShellItem item);void GetCurrentSelection(out IShellItem item);
            void SetFileName([MarshalAs(UnmanagedType.LPWStr)]string name);void GetFileName([MarshalAs(UnmanagedType.LPWStr)]out string name);
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)]string title);void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)]string text);void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)]string text);
            void GetResult(out IShellItem item);
        }
        [ComImport,Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItem {
            void BindToHandler(IntPtr a,ref Guid b,ref Guid c,out IntPtr d);void GetParent(out IShellItem p);
            void GetDisplayName(uint kind,[MarshalAs(UnmanagedType.LPWStr)]out string name);
        }
        // Folders only, of the real file system, must exist, does not change the current directory
        const uint Options=0x20|0x40|0x800|0x8;
        const uint FilePath=0x80058000;
        static IFileDialog Make(string title,out uint options) {
            var dialog=(IFileDialog)new Dialog();
            dialog.GetOptions(out options);
            dialog.SetOptions(options|Options);
            dialog.GetOptions(out options);
            dialog.SetTitle(title);
            dialog.SetOkButtonLabel(title);
            return dialog;
        }
        // null if the user changed their mind
        internal static string Pick(IntPtr owner,string title) {
            uint options;
            var dialog=Make(title,out options);
            try {
                if(dialog.Show(owner)!=0) return null;
                IShellItem item;
                string path;
                dialog.GetResult(out item);
                item.GetDisplayName(FilePath,out path);
                return path;
            } finally { Marshal.ReleaseComObject(dialog); }
        }
        // Builds the window without showing it.
        internal static bool Check() {
            uint options;
            Marshal.ReleaseComObject(Make("Test",out options));
            return (options&Options)==Options;
        }
    }
}
