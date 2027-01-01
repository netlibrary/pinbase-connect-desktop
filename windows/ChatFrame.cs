using System;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

namespace Pinbase {
    static class Native {
        [StructLayout(LayoutKind.Sequential)] internal struct Rect { public int Left,Top,Right,Bottom; }
        [StructLayout(LayoutKind.Sequential)] internal struct Placement { public int Length,Flags,Show; public Point Min,Max; public Rect Normal; }
        [StructLayout(LayoutKind.Sequential)] internal struct Monitor { public int Size; public Rect Whole,Work; public int Flags; }
        [StructLayout(LayoutKind.Sequential)] internal struct Tracking { public int Size,Flags; public IntPtr Window; public int Hover; }
        [DllImport("user32.dll")] internal static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
        [DllImport("user32.dll")] internal static extern int GetDpiForWindow(IntPtr window);
        [DllImport("user32.dll")] internal static extern int GetSystemMetricsForDpi(int which,int dpi);
        [DllImport("dwmapi.dll")] internal static extern int DwmSetWindowAttribute(IntPtr window,int which,ref int value,int size);
        [DllImport("user32.dll")] internal static extern bool SetWindowPos(IntPtr window,IntPtr after,int x,int y,int w,int h,uint flags);
        [DllImport("user32.dll")] internal static extern bool GetWindowPlacement(IntPtr window,ref Placement value);
        [DllImport("user32.dll")] internal static extern bool IsZoomed(IntPtr window);
        [DllImport("user32.dll")] internal static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")] internal static extern bool ShowWindow(IntPtr window,int command);
        [DllImport("user32.dll")] internal static extern IntPtr SendMessage(IntPtr window,int message,IntPtr w,IntPtr l);
        [DllImport("user32.dll")] internal static extern IntPtr MonitorFromRect(ref Rect rect,int flags);
        [DllImport("user32.dll")] internal static extern IntPtr MonitorFromWindow(IntPtr window,int flags);
        [DllImport("user32.dll")] internal static extern bool GetMonitorInfo(IntPtr monitor,ref Monitor value);
        [DllImport("user32.dll")] internal static extern bool TrackMouseEvent(ref Tracking value);
        [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] internal static extern bool AllowSetForegroundWindow(int process);
    }

    // The three buttons of Windows, in a small window of their own above the page. That way Windows knows where they
    // are and shows its layouts at the middle one.
    sealed class CaptionButtons:Control {
        const int Min=8,Max=9,Close=20;
        int hot,pressed;
        internal bool Dark,Zoomed;
        internal int Cell=46;
        internal CaptionButtons() {
            SetStyle(ControlStyles.AllPaintingInWmPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.UserPaint|ControlStyles.ResizeRedraw,true);
            SetStyle(ControlStyles.Selectable,false);
        }
        int Hit(int x) { return x<Cell ? Min : x<2*Cell ? Max : Close; }
        void Heat(int hit) {
            if(hot==hit) return;
            hot=hit;Invalidate();
            if(hit==0) { pressed=0;return; }
            var leave=new Native.Tracking {Flags=0x12,Window=Handle}; // TME_NONCLIENT | TME_LEAVE
            leave.Size=Marshal.SizeOf(leave);
            Native.TrackMouseEvent(ref leave);
        }
        protected override void WndProc(ref Message m) {
            switch(m.Msg) {
                case 0x84: // WM_NCHITTEST
                    m.Result=(IntPtr)Hit(PointToClient(ChatFrame.Position(m.LParam)).X);return;
                case 0xA0: Heat((int)m.WParam);break; // WM_NCMOUSEMOVE
                case 0x2A2: Heat(0);break; // WM_NCMOUSELEAVE
                case 0xA1: case 0xA3: pressed=(int)m.WParam;return; // press, once or twice
                case 0xA2: { // release
                    int hit=(int)m.WParam;
                    bool same=hit==pressed;
                    pressed=0;
                    if(!same) return;
                    // SC_MINIMIZE, SC_CLOSE, SC_RESTORE or SC_MAXIMIZE
                    int command=hit==Min ? 0xF020 : hit==Close ? 0xF060 : Zoomed ? 0xF120 : 0xF030;
                    Native.SendMessage(FindForm().Handle,0x112,(IntPtr)command,IntPtr.Zero);return; }
            }
            base.WndProc(ref m);
        }
        protected override void OnPaint(PaintEventArgs e) {
            bool contrast=SystemInformation.HighContrast;
            e.Graphics.Clear(BackColor);
            using(var font=new Font("Segoe MDL2 Assets",Cell*10/46f,GraphicsUnit.Pixel))
                for(int i=0;i<3;i++) {
                    var cell=new Rectangle(i*Cell,0,Cell,Height);
                    bool on=hot==Hit(cell.X+1);
                    if(on) using(var fill=new SolidBrush(contrast ? SystemColors.Highlight : i==2 ? Color.FromArgb(196,43,28) : Dark ? Color.FromArgb(31,45,82) : Color.FromArgb(221,228,250)))
                        e.Graphics.FillRectangle(fill,cell);
                    TextRenderer.DrawText(e.Graphics,i==0 ? "\uE921" : i==1 ? (Zoomed ? "\uE923" : "\uE922") : "\uE8BB",font,cell,
                        !on ? ForeColor : contrast ? SystemColors.HighlightText : i==2 ? Color.White : ForeColor,
                        TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPadding);
                }
        }
    }

    // The window of the chats. The page fills it up to the top edge, Windows only draws the shadow and the corners.
    sealed class ChatFrame:Form {
        const int Bar=40;
        internal readonly CaptionButtons Buttons=new CaptionButtons();
        // The page goes in here.
        internal readonly Panel Page=new Panel();
        internal bool Dark;
        int dpi=96;
        internal int Scaled(int v) { return (int)Math.Round(v*dpi/96.0); }
        internal static Point Position(IntPtr message) { long l=message.ToInt64();return new Point((short)l,(short)(l>>16)); }

        // The rest of the app leaves scaling to Windows. This window does it itself, so that text stays sharp on every screen.
        internal static T PerMonitor<T>(Func<T> make) {
            var before=Native.SetThreadDpiAwarenessContext((IntPtr)(-4));
            try { return make(); } finally { if(before!=IntPtr.Zero) Native.SetThreadDpiAwarenessContext(before); }
        }
        // place: what Place() returned the last time, or null
        internal static ChatFrame Create(Icon icon,string place) {
            return PerMonitor(()=>{
                var frame=new ChatFrame {Icon=icon};
                frame.CreateHandle();
                frame.Restore(place);
                return frame;
            });
        }
        ChatFrame() {
            AutoScaleMode=AutoScaleMode.None;FormBorderStyle=FormBorderStyle.Sizable;StartPosition=FormStartPosition.Manual;Text="Pinbase Desktop";
            Controls.Add(Buttons);Controls.Add(Page);Buttons.BringToFront();
        }
        protected override void OnHandleCreated(EventArgs e) {
            base.OnHandleCreated(e);
            dpi=Native.GetDpiForWindow(Handle);
            Theme();
            // Without a title bar, see WM_NCCALCSIZE below
            Native.SetWindowPos(Handle,IntPtr.Zero,0,0,0,0,0x1|0x2|0x4|0x10|0x20);
        }
        internal event Action Themed;
        void Theme() {
            Dark=Equals(Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize","AppsUseLightTheme",1),0);
            int on=Dark ? 1 : 0;
            bool contrast=SystemInformation.HighContrast;
            BackColor=contrast ? SystemColors.Window : Dark ? Color.FromArgb(15,22,40) : Color.FromArgb(244,246,252);
            ForeColor=contrast ? SystemColors.WindowText : Dark ? Color.FromArgb(224,230,243) : Color.FromArgb(27,38,66);
            Buttons.Dark=Dark;Buttons.Invalidate();
            Native.DwmSetWindowAttribute(Handle,20,ref on,4);
            if(Themed!=null) Themed();
        }

        // ---- Size and place

        static Native.Monitor MonitorOf(IntPtr monitor) {
            var info=new Native.Monitor();
            info.Size=Marshal.SizeOf(info);
            Native.GetMonitorInfo(monitor,ref info);
            return info;
        }
        // "left,top,right,bottom,maximized" of the window as it is without being maximized
        internal string Place() {
            return PerMonitor(()=>{
                var p=new Native.Placement();
                p.Length=Marshal.SizeOf(p);
                Native.GetWindowPlacement(Handle,ref p);
                // Windows counts these from the corner of the area that the taskbar leaves free.
                var screen=MonitorOf(Native.MonitorFromWindow(Handle,2));
                int x=screen.Work.Left-screen.Whole.Left,y=screen.Work.Top-screen.Whole.Top;
                bool max=Native.IsZoomed(Handle) || Native.IsIconic(Handle) && (p.Flags&2)!=0;
                return string.Join(",",p.Normal.Left+x,p.Normal.Top+y,p.Normal.Right+x,p.Normal.Bottom+y,max ? 1 : 0);
            });
        }
        void Restore(string place) {
            int part;
            var saved=(place ?? "").Split(',').Select(s=>int.TryParse(s,out part) ? (int?)part : null).ToArray();
            bool known=saved.Length==5 && saved.All(s=>s!=null) && saved[2]>saved[0] && saved[3]>saved[1];
            var at=known ? new Native.Rect {Left=saved[0].Value,Top=saved[1].Value,Right=saved[2].Value,Bottom=saved[3].Value} :
                new Native.Rect {Left=Cursor.Position.X,Top=Cursor.Position.Y,Right=Cursor.Position.X+1,Bottom=Cursor.Position.Y+1};
            var work=MonitorOf(Native.MonitorFromRect(ref at,2)).Work;
            // Moving there first takes over the scale of that screen.
            Native.SetWindowPos(Handle,IntPtr.Zero,work.Left,work.Top,0,0,0x1|0x4|0x10);
            int width=Math.Min(work.Right-work.Left,known ? at.Right-at.Left : Scaled(1200));
            int height=Math.Min(work.Bottom-work.Top,known ? at.Bottom-at.Top : Scaled(780));
            int x=known ? Math.Max(work.Left,Math.Min(work.Right-width,at.Left)) : (work.Left+work.Right-width)/2;
            int y=known ? Math.Max(work.Top,Math.Min(work.Bottom-height,at.Top)) : (work.Top+work.Bottom-height)/2;
            Native.SetWindowPos(Handle,IntPtr.Zero,x,y,width,height,0x4|0x10);
            if(known && saved[4]==1) WindowState=FormWindowState.Maximized;
        }
        internal void Front() {
            Show();
            if(Native.IsIconic(Handle)) Native.ShowWindow(Handle,9); // back to maximized if it was
            Activate();
        }

        // When Windows restores the window, WinForms sets it once more and adds a title bar that is not there.
        bool restoring;
        protected override void SetBoundsCore(int x,int y,int width,int height,BoundsSpecified which) {
            if(!restoring) base.SetBoundsCore(x,y,width,height,which);
        }
        // If the user makes the page smaller, its title bar shrinks as well. The buttons must not cover what comes below it.
        double shrink=1;
        internal void Shrink(double zoom) { shrink=Math.Min(1,zoom);Arrange(); }
        void Arrange() {
            Buttons.Zoomed=Native.IsZoomed(Handle);
            // The uppermost pixels resize the window.
            int w=ClientSize.Width,top=Buttons.Zoomed ? 0 : Scaled(4);
            Buttons.Cell=Scaled(46);
            Buttons.SetBounds(w-3*Buttons.Cell,top,3*Buttons.Cell,(int)(Scaled(Bar)*shrink));
            Page.SetBounds(0,top,w,Math.Max(0,ClientSize.Height-top));
        }
        protected override void OnResize(EventArgs e) { base.OnResize(e);if(IsHandleCreated) Arrange(); }
        protected override void WndProc(ref Message m) {
            switch(m.Msg) {
                case 0x83: if(m.WParam!=IntPtr.Zero) { // WM_NCCALCSIZE: no title bar, but the invisible borders of Windows at the sides
                    int top=Marshal.ReadInt32(m.LParam,4);
                    DefWndProc(ref m);
                    int d=Native.GetDpiForWindow(Handle);
                    if(d==0) d=96;
                    if(Native.IsZoomed(Handle)) top+=Native.GetSystemMetricsForDpi(33,d)+Native.GetSystemMetricsForDpi(92,d);
                    Marshal.WriteInt32(m.LParam,4,top);
                    m.Result=IntPtr.Zero;return;
                } break;
                case 0x84: { // WM_NCHITTEST
                    DefWndProc(ref m);
                    if(m.Result!=(IntPtr)1) return;
                    var p=PointToClient(Position(m.LParam));
                    if(!Native.IsZoomed(Handle) && p.Y<Scaled(4)) m.Result=(IntPtr)(p.X<Scaled(8) ? 13 : p.X>=ClientSize.Width-Scaled(8) ? 14 : 12);
                    else if(p.Y<Scaled(Bar)) m.Result=(IntPtr)2;
                    return; }
                case 0x24: // WM_GETMINMAXINFO: 640 x 480 for the page, plus the borders
                    base.WndProc(ref m);
                    Marshal.WriteInt32(m.LParam,24,Scaled(656));Marshal.WriteInt32(m.LParam,28,Scaled(492));return;
                case 0x47: restoring=true;try { base.WndProc(ref m); } finally { restoring=false; } return; // WM_WINDOWPOSCHANGED
                case 0x1A: base.WndProc(ref m);Theme();return; // WM_SETTINGCHANGE
                case 0x2E0: { // WM_DPICHANGED
                    dpi=(int)(m.WParam.ToInt64()&0xFFFF);
                    var r=(Native.Rect)Marshal.PtrToStructure(m.LParam,typeof(Native.Rect));
                    Native.SetWindowPos(Handle,IntPtr.Zero,r.Left,r.Top,r.Right-r.Left,r.Bottom-r.Top,0x4|0x10);
                    Arrange();return; }
            }
            base.WndProc(ref m);
        }
    }
}
