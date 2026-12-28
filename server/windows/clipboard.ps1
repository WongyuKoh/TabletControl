param(
    [Parameter(Mandatory = $true)] [ValidateSet('copy-text', 'copy-png', 'read')] [string] $Action,
    [ValidatePattern('^(read|mark|[0-9]{1,10})$')] [string] $Since = 'read'
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$utf8 = [System.Text.UTF8Encoding]::new($false, $true)
$maxPng = 20MB
$maxPixels = 16777216

if ($Action -ne 'read') {
    # Windows PowerShell의 텍스트 파이프를 거치지 않고 원본 바이트를 받는다.
    $payload = [System.IO.MemoryStream]::new()
    try {
        [Console]::OpenStandardInput().CopyTo($payload)
        if ($Action -eq 'copy-text') {
            $text = $utf8.GetString($payload.ToArray())
            [System.Windows.Forms.Clipboard]::SetText($text, [System.Windows.Forms.TextDataFormat]::UnicodeText)
        } else {
            if ($payload.Length -gt $maxPng) { throw 'PNG too large' }
            $payload.Position = 0
            try {
                $image = [System.Drawing.Image]::FromStream($payload, $false, $true)
            } catch [System.ArgumentException] {
                [Console]::WriteLine('invalid')
                exit 0
            }
            try {
                if (([long] $image.Width * $image.Height) -gt $maxPixels) { throw 'PNG too large' }
                $formats = [System.Windows.Forms.DataObject]::new()
                $formats.SetImage($image)
                # 일반 앱의 비트맵 붙여넣기와 투명도를 보존하는 원본 PNG를 함께 등록한다.
                $payload.Position = 0
                $formats.SetData('PNG', $false, $payload)
                [System.Windows.Forms.Clipboard]::SetDataObject($formats, $true, 5, 60)
            } finally {
                $image.Dispose()
            }
        }
        [Console]::WriteLine('copied')
    } finally {
        $payload.Dispose()
    }
    exit 0
}

# 변경 번호로 로컬 복사와 웹 세션 안에서만 쓰는 복사본을 구분한다.
# 등록된 PNG는 관리 객체 역직렬화를 거치지 않고 최대 크기까지만 원본 바이트로 읽는다.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class TabletClipboard {
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern uint RegisterClipboardFormat(string name);
    [DllImport("user32.dll")] private static extern bool IsClipboardFormatAvailable(uint format);
    [DllImport("user32.dll")] private static extern bool OpenClipboard(IntPtr window);
    [DllImport("user32.dll")] private static extern bool CloseClipboard();
    [DllImport("user32.dll")] private static extern IntPtr GetClipboardData(uint format);
    [DllImport("kernel32.dll")] private static extern UIntPtr GlobalSize(IntPtr handle);
    [DllImport("kernel32.dll")] private static extern IntPtr GlobalLock(IntPtr handle);
    [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(IntPtr handle);

    public static byte[] ReadPng(int limit) {
        uint format = RegisterClipboardFormat("PNG");
        if (format == 0 || !IsClipboardFormatAvailable(format)) return null;
        if (!OpenClipboard(IntPtr.Zero)) throw new InvalidOperationException("Clipboard unavailable");
        byte[] bytes;
        try {
            IntPtr handle = GetClipboardData(format);
            if (handle == IntPtr.Zero) return null;
            ulong size = GlobalSize(handle).ToUInt64();
            if (size < 8 || size > (ulong)limit + 4096) return null;
            IntPtr pointer = GlobalLock(handle);
            if (pointer == IntPtr.Zero) return null;
            try {
                bytes = new byte[(int)size];
                Marshal.Copy(pointer, bytes, 0, bytes.Length);
            } finally {
                GlobalUnlock(handle);
            }
        } finally {
            CloseClipboard();
        }
        byte[] signature = { 137, 80, 78, 71, 13, 10, 26, 10 };
        for (int i = 0; i < signature.Length; i++) if (bytes[i] != signature[i]) return null;
        for (int offset = 8; offset <= bytes.Length - 12;) {
            uint length = ((uint)bytes[offset] << 24) | ((uint)bytes[offset+1] << 16) |
                          ((uint)bytes[offset+2] << 8) | bytes[offset+3];
            if (length > bytes.Length - offset - 12) return null;
            bool last = length == 0 && bytes[offset+4] == 'I' && bytes[offset+5] == 'E' &&
                        bytes[offset+6] == 'N' && bytes[offset+7] == 'D';
            offset += 12 + (int)length;
            if (last) {
                if (offset > limit) return null;
                if (offset != bytes.Length) Array.Resize(ref bytes, offset);
                return bytes;
            }
        }
        return null;
    }
}
'@

for ($attempt = 0; $attempt -lt 3; $attempt++) {
    $number = [TabletClipboard]::GetClipboardSequenceNumber()
    if ($number -eq 0) { throw 'Clipboard unavailable' }
    $change = $number.ToString([System.Globalization.CultureInfo]::InvariantCulture)
    $item = @{ change = $change }
    if ($Since -eq 'mark' -or $Since -eq $change) { break }

    $text = [System.Windows.Forms.Clipboard]::GetText([System.Windows.Forms.TextDataFormat]::UnicodeText)
    if ($text.Length -gt 0) {
        if ($text.Length -le 1MB) { $item.text = $text }
    } else {
        $png = [TabletClipboard]::ReadPng($maxPng)
        if ($null -ne $png) {
            $item.png = [Convert]::ToBase64String($png)
        } else {
            $image = [System.Windows.Forms.Clipboard]::GetImage()
            if ($null -ne $image) {
                $buffer = [System.IO.MemoryStream]::new()
                try {
                    if (([long] $image.Width * $image.Height) -le $maxPixels) {
                        $image.Save($buffer, [System.Drawing.Imaging.ImageFormat]::Png)
                        if ($buffer.Length -le $maxPng) { $item.png = [Convert]::ToBase64String($buffer.ToArray()) }
                    }
                } finally {
                    $image.Dispose()
                    $buffer.Dispose()
                }
            }
        }
    }
    if ($number -eq [TabletClipboard]::GetClipboardSequenceNumber()) { break }
    if ($attempt -eq 2) { throw 'Clipboard changed' }
}

# 20MB PNG를 base64로 인코딩한 결과까지 담도록 JSON 길이 제한을 명시한다.
Add-Type -AssemblyName System.Web.Extensions
$serializer = [System.Web.Script.Serialization.JavaScriptSerializer]::new()
$serializer.MaxJsonLength = 28MB
$bytes = $utf8.GetBytes($serializer.Serialize($item))
$output = [Console]::OpenStandardOutput()
$output.Write($bytes, 0, $bytes.Length)
$output.Flush()
