param([Parameter(Mandatory,ParameterSetName='single')][int]$RootProcess, [switch]$InventoryOnly,
      [Parameter(Mandatory,ParameterSetName='stream')][switch]$Stream)
$ErrorActionPreference='Stop'
if ($Stream) {
    while ($line = [Console]::ReadLine()) {
        if ($line -eq 'quit') { break }
        $root = [int]$line
        $entries = Get-CimInstance Win32_PerfRawData_PerfProc_Process -Property Name,IDProcess,CreatingProcessID,PercentProcessorTime,ElapsedTime,WorkingSetPrivate,Timestamp_Sys100NS
        $known = @{}
        foreach ($entry in $entries) {
            if ($entry.IDProcess -eq $root) { $known[$root] = $entry }
        }
        do {
            $count = $known.Count
            foreach ($entry in $entries) {
                $parent = $known[[int]$entry.CreatingProcessID]
                if ($parent -and $entry.ElapsedTime -ge $parent.ElapsedTime) { $known[[int]$entry.IDProcess] = $entry }
            }
        } while ($count -ne $known.Count)
        $rows = @(foreach ($item in $known.Values) {
            [pscustomobject]@{name=($item.Name -replace '#\d+$','');pid=$item.IDProcess;parent=$item.CreatingProcessID;started=[string]$item.ElapsedTime
                privateWorkingSetBytes=$item.WorkingSetPrivate;cpuMs=$item.PercentProcessorTime/10000;sampledMs=$item.Timestamp_Sys100NS/10000}
        })
        [Console]::WriteLine((ConvertTo-Json -InputObject $rows -Compress))
    }
    exit
}
$processes=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,ExecutablePath)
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
        [pscustomobject]@{name=$process.Name;pid=$number;parent=$process.ParentProcessId;path=$process.ExecutablePath;privateWorkingSetBytes=$memory[$number]}
    }
})
ConvertTo-Json -InputObject $result -Compress
