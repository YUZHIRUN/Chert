import { execFile } from 'node:child_process'
import { join } from 'node:path'

// Only the fixed reader is executable. Untrusted document bytes arrive over stdin, never as paths or script text.
const reader = String.raw`$ErrorActionPreference = 'Stop'
$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
if ($env:CHERT_FORMAT -eq 'pdf') {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime]
  $null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType=WindowsRuntime]
  $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
  $null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType=WindowsRuntime]
  $null = [Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapEncoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetGenericArguments().Length -eq 1 -and
    $_.GetParameters().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
  } | Select-Object -First 1
  function Wait-WinRT($operation, $type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
    return $task.GetAwaiter().GetResult()
  }
  $inputStream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
  $writer = [Windows.Storage.Streams.DataWriter]::new($inputStream)
  $writer.WriteBytes($bytes)
  $null = Wait-WinRT $writer.StoreAsync() ([uint32])
  $null = $writer.DetachStream()
  $inputStream.Seek(0)
  $pdf = Wait-WinRT ([Windows.Data.Pdf.PdfDocument]::LoadFromStreamAsync($inputStream)) ([Windows.Data.Pdf.PdfDocument])
  if ($pdf.PageCount -gt [int]$env:CHERT_SLOTS) { exit 9 }
  $asAction = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and !$_.IsGenericMethod -and $_.GetParameters().Length -eq 1
  } | Select-Object -First 1
  $size = 0
  for ($index=0; $index -lt $pdf.PageCount; $index++) {
    $page = $pdf.GetPage($index)
    $outputStream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
    $options = [Windows.Data.Pdf.PdfPageRenderOptions]::new()
    $options.BitmapEncoderId = [Windows.Graphics.Imaging.BitmapEncoder]::PngEncoderId
    if ($page.Size.Width -gt $page.Size.Height) { $options.DestinationWidth = 1584 }
    else { $options.DestinationHeight = 1584 }
    $pending = $page.RenderToStreamAsync($outputStream,$options)
    $asAction.Invoke($null, @($pending)).Wait()
    $size += $outputStream.Size
    if ($size -gt 8388608) { exit 10 }
    $outputStream.Seek(0)
    $reader = [Windows.Storage.Streams.DataReader]::new($outputStream)
    $null = Wait-WinRT $reader.LoadAsync($outputStream.Size) ([uint32])
    $image = [byte[]]::new($outputStream.Size)
    $reader.ReadBytes($image)
    [Console]::WriteLine([Convert]::ToBase64String($image))
    $reader.Dispose()
    $page.Dispose()
  }
  exit 0
}
Add-Type -AssemblyName System.IO.Compression
$stream = [IO.MemoryStream]::new($bytes,$false)
$zip = [IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Read)
$settings = [Xml.XmlReaderSettings]::new()
$settings.DtdProcessing = 'Prohibit'
$settings.XmlResolver = $null
$settings.MaxCharactersInDocument = 4194304
$length = 0
function Read-Part($part) {
  $script:length += $part.Length
  if ($script:length -gt 8388608) { exit 10 }
  $reader = [Xml.XmlReader]::Create($part.Open(),$settings)
  $xml = [Xml.XmlDocument]::new()
  $xml.XmlResolver = $null
  try { $xml.Load($reader) } finally { $reader.Close() }
  return $xml
}
$text = [Text.StringBuilder]::new()
function Add-Line($line) {
  if ($line) { $null = $text.AppendLine($line) }
  if ($text.Length -gt 24000) { exit 10 }
}
if ($env:CHERT_FORMAT -eq 'xlsx') {
  $strings = $zip.GetEntry('xl/sharedStrings.xml')
  $values = @()
  if ($strings) { $values = @((Read-Part $strings).SelectNodes("//*[local-name()='si']") | ForEach-Object { $_.InnerText }) }
  foreach ($sheet in ($zip.Entries | Where-Object { $_.FullName -match '^xl/worksheets/sheet\d+\.xml$' } | Sort-Object { $_.FullName.Length }, FullName)) {
    Add-Line ('[' + $sheet.Name + ']')
    foreach ($row in (Read-Part $sheet).SelectNodes("//*[local-name()='row']")) {
      $cells = foreach ($cell in $row.SelectNodes("./*[local-name()='c']")) {
        $value = $cell.SelectSingleNode("./*[local-name()='v' or local-name()='is']")
        if ($null -eq $value) { continue }
        $content = $value.InnerText
        if ($cell.GetAttribute('t') -eq 's') { $content = $values[[int]$content] }
        $cell.GetAttribute('r') + '=' + $content
      }
      Add-Line ($cells -join [char]9)
    }
  }
} else {
  $pattern = if ($env:CHERT_FORMAT -eq 'docx') { '^word/document\.xml$' } else { '^ppt/slides/slide\d+\.xml$' }
  foreach ($part in ($zip.Entries | Where-Object { $_.FullName -match $pattern } | Sort-Object { $_.FullName.Length }, FullName)) {
    if ($env:CHERT_FORMAT -eq 'pptx') { Add-Line ('[' + $part.Name + ']') }
    foreach ($p in (Read-Part $part).SelectNodes("//*[local-name()='p']")) {
      Add-Line (($p.SelectNodes(".//*[local-name()='t']") | ForEach-Object { $_.InnerText }) -join '')
    }
  }
}
$zip.Dispose()
[Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text.ToString().Trim())))
`

export async function readDocument(format: string, data: string, slots: number) {
  if (process.platform !== 'win32') throw Error('此系统暂不支持 Office 与 PDF 附件，可粘贴文字或截图。')
  if (!['docx','pptx','xlsx','pdf'].includes(format) || !Number.isInteger(slots) || slots < 1 || slots > 8 ||
      typeof data !== 'string' || data.length > 11184812 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data) ||
      (format === 'pdf' ? !data.startsWith('JVBER') : !data.startsWith('UEsDB')))
    throw Error('文档格式不符，可能文件损坏或已加密。')
  const executable = join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
  return new Promise<{pages:string[]} | {text:string}>((resolve, reject) => {
    const child = execFile(executable, ['-NoLogo','-NoProfile','-NonInteractive','-Command',reader], {
      env: { ...process.env, CHERT_FORMAT: format, CHERT_SLOTS: String(slots) },
      timeout: 25000, windowsHide: true, maxBuffer: 12 * 1024 * 1024, encoding: 'utf8',
    }, (error, output) => {
      if (error?.code === 9) return reject(Error('PDF 页数超出可用附件数，每页占 1 个位置。'))
      if (error?.code === 10) return reject(Error('文档内容过长，请摘取片段或截图。'))
      if (error || !output.trim()) return reject(Error('无法提取文档，请检查文件内容、加密状态和系统组件。'))
      if (format === 'pdf') resolve({ pages: output.trim().split(/\s+/) })
      else resolve({ text: Buffer.from(output.trim(), 'base64').toString('utf8') })
    })
    child.stdin?.on('error', error => {
      if ((error as NodeJS.ErrnoException).code !== 'EPIPE') reject(Error('文档读取中断。'))
    })
    child.stdin?.end(data)
  })
}
