[CmdletBinding()]
param([ValidateSet('development','acceptance')][string]$Environment = 'acceptance')
$ErrorActionPreference = 'Stop'
$repoPath = Split-Path -Parent $PSScriptRoot
$project = if($Environment -eq 'acceptance'){'tfm-inc001-acceptance'}else{'tfm-inc001-local'}
$envName = if($Environment -eq 'acceptance'){'.env.acceptance'}else{'.env'}
$composeArgs = @('compose','--project-name',$project,'--env-file',(Join-Path $repoPath $envName),'--file',(Join-Path $repoPath 'compose.yaml'))
if($Environment -eq 'acceptance'){$composeArgs += @('--file',(Join-Path $repoPath 'compose.acceptance.yaml'))}
$composeArgs += @('--profile','application')
function Invoke-Compose([string[]]$Arguments) {
    $output = & docker @composeArgs @Arguments
    if($LASTEXITCODE -ne 0){throw 'Falló la comprobación de persistencia; se conservan datos.'}
    return $output
}
$source = @'
import os,json,hashlib
os.environ.setdefault('DJANGO_SETTINGS_MODULE','config.settings')
import django
django.setup()
from access.models import User,Grant,AuditEvent
def digest(rows):
 return hashlib.sha256(json.dumps(list(rows),default=str,sort_keys=True).encode()).hexdigest()
print(json.dumps({'accounts':User.objects.count(),'account_digest':digest(User.objects.order_by('id').values('id','email','display_name','status','scope_id')),'grant_digest':digest(Grant.objects.order_by('id').values('id','user_id','scope_id','resource_id','capability','delegable','revoked_at')),'event_ids':list(map(str,AuditEvent.objects.order_by('id').values_list('id',flat=True)))}))
'@
function Snapshot {
    $json = $source | & docker @composeArgs exec -T backend python -
    if($LASTEXITCODE -ne 0){throw 'No se pudo leer la instantánea de persistencia.'}
    return ($json | ConvertFrom-Json)
}
$before = Snapshot
if($before.accounts -lt 7){throw 'Se requieren bootstrap y escenarios sintéticos antes de esta verificación.'}
# Solo este proyecto, sin borrar contenedores, volúmenes ni mensajes.
$null = Invoke-Compose @('stop','frontend','mail-worker','backend','postgres','redis','mailpit')
$null = Invoke-Compose @('start','--wait','postgres','redis','mailpit','backend','mail-worker','frontend')
$after = Snapshot
if($before.account_digest -ne $after.account_digest -or $before.grant_digest -ne $after.grant_digest){throw 'Cuentas o concesiones cambiaron tras reinicio.'}
$afterEvents = [Collections.Generic.HashSet[string]]::new()
foreach($id in $after.event_ids){$null=$afterEvents.Add($id)}
foreach($id in $before.event_ids){if(-not $afterEvents.Contains($id)){throw 'No se conservó un evento anterior.'}}
Write-Output "Persistencia verificada en $project`: $($before.accounts) cuentas, concesiones y $($before.event_ids.Count) eventos anteriores conservados tras reiniciar los seis servicios."
