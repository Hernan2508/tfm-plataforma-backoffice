$ErrorActionPreference='Stop'
Import-Module (Join-Path (Split-Path -Parent $PSScriptRoot) 'OperationalReview.psm1') -Force
$lines=@('not json','{"email":"secret@example.test"}','{"operation":"untrusted","elapsed_ms":123}')
$lines+=@(1..20|ForEach-Object { @{operation='accounts.list';elapsed_ms=$_} | ConvertTo-Json -Compress })
$result=@(Get-OperationalMetricSummary -Lines $lines)
if($result.Count -ne 1 -or $result[0].samples -ne 20 -or $result[0].p50_ms -ne 10 -or $result[0].p95_ms -ne 19){throw 'La agregación o su filtro fallaron.'}
if(($result|ConvertTo-Json) -match 'secret|email|untrusted'){throw 'Se conservaron campos fuera de la lista permitida.'}
Import-Module (Join-Path (Split-Path -Parent $PSScriptRoot) 'DailyBackup.psm1') -Force
$rejected=$false
try { Invoke-ProjectDailyBackup -Inventory ([pscustomobject]@{project='other';containers=@()}) } catch { $rejected=$true }
if(-not $rejected){throw 'El respaldo admitió un inventario ajeno.'}
Write-Output 'Operational metric aggregation and backup inventory rejection passed; no Docker or live backup executed.'
