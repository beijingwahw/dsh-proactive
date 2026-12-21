param([Parameter(Mandatory=$true)][string]$Request,[Parameter(Mandatory=$true)][string]$Report)
$ErrorActionPreference='Stop'
if(-not $IsWindows){throw 'Windows job accounting is required; no single-process fallback'}
$taskRequestPath=[IO.Path]::GetFullPath($Request)
$taskReportPath=[IO.Path]::GetFullPath($Report)
if(Test-Path -LiteralPath $taskReportPath){throw 'Existing process report forbids automatic replay'}
$taskRaw=[IO.File]::ReadAllText($taskRequestPath)
$taskRequest=$taskRaw | ConvertFrom-Json
$taskHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($taskRaw))).ToLowerInvariant()
$taskReport=[ordered]@{version='process-tree-report.v1';runId=[Guid]::NewGuid().ToString();requestSha256=$taskHash;request=$taskRequest;status='starting';hostStartedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
function Save-TaskReport {
  $taskBytes=[Text.Encoding]::UTF8.GetBytes(($taskReport | ConvertTo-Json -Depth 30))
  $taskTemp=$taskReportPath+'.'+[Guid]::NewGuid().ToString()+'.tmp'
  $taskStream=[IO.File]::Open($taskTemp,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try{$taskStream.Write($taskBytes);$taskStream.Flush($true)}finally{$taskStream.Dispose()}
  [IO.File]::Move($taskTemp,$taskReportPath,$true)
}
# Exclusive reservation precedes compilation, launch and any worker effect.
$taskReservation=[IO.File]::Open($taskReportPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
$taskReservation.Dispose()
try {
  Save-TaskReport
  if($taskRequest.version -ne 'process-tree-request.v1' -or -not [IO.Path]::IsPathFullyQualified($taskRequest.executable) -or -not [IO.Path]::IsPathFullyQualified($taskRequest.cwd) -or $null -eq $taskRequest.args){throw 'Invalid structured process request'}
  Add-Type -Path (Join-Path $PSScriptRoot 'lib/ProcessTreeMeter.cs')
  $taskStarted=[Action[uint32]]{param($taskPid) $taskReport.status='running';$taskReport.rootPid=$taskPid;Save-TaskReport}
  $taskMeasurement=[DshProcessTreeMeter]::Run($taskRequest.executable,[string[]]$taskRequest.args,$taskRequest.cwd,$taskReportPath+'.stdout',$taskReportPath+'.stderr',[double]$taskRequest.budget.cpuMs,[double]$taskRequest.budget.wallMs,[int]$taskRequest.pollMs,$taskStarted)
  $taskReport.measurement=$taskMeasurement;$taskReport.status='observed';$taskReport.hostFinishedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();Save-TaskReport
  if($taskMeasurement.rootExitCode -ne 0 -or $taskMeasurement.termination -ne 'none'){exit 1}
} catch {
  $taskReport.status='unidentifiable';$taskReport.error=$_.Exception.Message;$taskReport.hostFinishedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();Save-TaskReport
  Write-Error $taskReport.error
  exit 1
}
