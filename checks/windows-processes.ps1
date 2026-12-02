param([Parameter(Mandatory)][int]$RootProcess, [switch]$InventoryOnly)
$ErrorActionPreference='Stop'
$processes=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name)
$known=[Collections.Generic.HashSet[int]]::new()
[void]$known.Add($RootProcess)
do {
    $count=$known.Count
    foreach($process in $processes){
        if($known.Contains([int]$process.ParentProcessId)){[void]$known.Add([int]$process.ProcessId)}
    }
} while($count -ne $known.Count)
$memory=@{}
if (-not $InventoryOnly) {
    foreach ($sample in Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Property IDProcess,WorkingSetPrivate) {
        $memory[[int]$sample.IDProcess] = [long]$sample.WorkingSetPrivate
    }
}
$result=@(foreach($process in $processes){
    $number=[int]$process.ProcessId
    if($known.Contains($number)){
        [pscustomobject]@{name=$process.Name;pid=$number;privateWorkingSetBytes=$memory[$number]}
    }
})
ConvertTo-Json -InputObject $result -Compress
