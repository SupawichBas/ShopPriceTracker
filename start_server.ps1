$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

$MimeTypes = @{
    '.html' = 'text/html; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.js'   = 'application/javascript; charset=utf-8'
    '.mjs'  = 'application/javascript; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.svg'  = 'image/svg+xml'
    '.png'  = 'image/png'
    '.jpg'  = 'image/jpeg'
    '.csv'  = 'text/csv; charset=utf-8'
}

# ใช้ TcpListener พอร์ต 0 เพื่อให้ Windows เลือกพอร์ตที่ว่างให้เสมอ ไม่ชนกับพอร์ต 8080 เดิม
$TcpListener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
$TcpListener.Start()
$Port = ([System.Net.IPEndPoint]$TcpListener.LocalEndpoint).Port
$Url = "http://127.0.0.1:$Port/index.html"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Family Shop Price Tracker is running!" -ForegroundColor Green
Write-Host "  URL: $Url" -ForegroundColor Yellow
Write-Host "  (Press Ctrl + C to stop)" -ForegroundColor Gray
Write-Host "==========================================================" -ForegroundColor Cyan

Start-Process $Url

try {
    while ($true) {
        $Client = $TcpListener.AcceptTcpClient()
        try {
            $Stream = $Client.GetStream()
            $Reader = New-Object System.IO.StreamReader($Stream, [System.Text.Encoding]::ASCII, $false, 1024, $true)
            $RequestLine = $Reader.ReadLine()
            if (-not [string]::IsNullOrWhiteSpace($RequestLine)) {
                while ($true) {
                    $HeaderLine = $Reader.ReadLine()
                    if ([string]::IsNullOrEmpty($HeaderLine)) { break }
                }
                $Parts = $RequestLine.Split(' ')
                $RawPath = if ($Parts.Length -ge 2) { $Parts[1].Split('?')[0] } else { '/' }
                $ReqPath = [Uri]::UnescapeDataString($RawPath.TrimStart('/'))
                if ([string]::IsNullOrWhiteSpace($ReqPath)) { $ReqPath = 'index.html' }

                $SafeRel = $ReqPath.Replace('/', [IO.Path]::DirectorySeparatorChar)
                $FullPath = [IO.Path]::GetFullPath((Join-Path $Root $SafeRel))

                if ($FullPath.StartsWith($Root, [StringComparison]::OrdinalIgnoreCase) -and (Test-Path $FullPath -PathType Leaf)) {
                    $Ext = [IO.Path]::GetExtension($FullPath).ToLowerInvariant()
                    $ContentType = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { 'application/octet-stream' }
                    $Body = [IO.File]::ReadAllBytes($FullPath)
                    $Header = "HTTP/1.1 200 OK`r`nContent-Type: $ContentType`r`nContent-Length: $($Body.Length)`r`nCache-Control: no-cache`r`nConnection: close`r`n`r`n"
                    $HeaderBytes = [System.Text.Encoding]::ASCII.GetBytes($Header)
                    $Stream.Write($HeaderBytes, 0, $HeaderBytes.Length)
                    $Stream.Write($Body, 0, $Body.Length)
                } else {
                    $NotFound = [System.Text.Encoding]::ASCII.GetBytes("HTTP/1.1 404 Not Found`r`nContent-Length: 9`r`nConnection: close`r`n`r`nNot Found")
                    $Stream.Write($NotFound, 0, $NotFound.Length)
                }
            }
        } finally {
            $Client.Close()
        }
    }
} finally {
    $TcpListener.Stop()
}
