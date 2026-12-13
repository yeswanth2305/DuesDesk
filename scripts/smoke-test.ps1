param([string]$Api = 'http://127.0.0.1:3000/api')

$ErrorActionPreference = 'Stop'

function Assert-Equal($actual, $expected, [string]$label) {
    if ($actual -ne $expected) {
        throw "$label expected $expected, received $actual."
    }
    Write-Output "$label = $actual"
}

try {
    $health = Invoke-RestMethod "$Api/health"
    Assert-Equal $health.status 'ready' 'API status'

    $runId = [guid]::NewGuid().ToString('N')
    $registration = @{
        name = 'Smoke Test Business'
        email = "smoke-$runId@example.com"
        password = [guid]::NewGuid().ToString('N')
    } | ConvertTo-Json
    $session = Invoke-RestMethod "$Api/auth/register" -Method Post -ContentType 'application/json' -Body $registration
    $headers = @{ Authorization = "Bearer $($session.token)" }

    $customer = Invoke-RestMethod "$Api/customers" -Method Post -Headers $headers -ContentType 'application/json' -Body '{"name":"Demo Customer"}'
    $invoiceBody = @{
        customerId = $customer._id
        items = @(@{ description = 'Consulting'; quantity = 1; unitPricePaise = 10000; gstRateBps = 1800 })
    } | ConvertTo-Json -Depth 4
    $invoice = Invoke-RestMethod "$Api/invoices" -Method Post -Headers $headers -ContentType 'application/json' -Body $invoiceBody
    Assert-Equal $invoice.totalPaise 11800 'Invoice total (paise)'

    $invoiceUri = "$Api/invoices/$($invoice._id)"
    $paymentUri = "$invoiceUri/payments"
    $paymentHeaders = $headers.Clone()
    $key = [guid]::NewGuid().ToString()
    $paymentHeaders['Idempotency-Key'] = $key
    $body = '{"amountPaise":5000}'

    $first = Invoke-WebRequest $paymentUri -UseBasicParsing -Method Post -Headers $paymentHeaders -ContentType 'application/json' -Body $body
    Assert-Equal $first.StatusCode 201 'First payment HTTP status'
    $afterFirst = Invoke-RestMethod $invoiceUri -Headers $headers
    Assert-Equal $afterFirst.balancePaise 6800 'Balance after first payment (paise)'

    $retry = Invoke-WebRequest $paymentUri -UseBasicParsing -Method Post -Headers $paymentHeaders -ContentType 'application/json' -Body $body
    Assert-Equal $retry.StatusCode 200 'Repeated payment HTTP status'
    $afterRetry = Invoke-RestMethod $invoiceUri -Headers $headers
    Assert-Equal $afterRetry.balancePaise 6800 'Balance after retry (paise)'
    $payments = Invoke-RestMethod $paymentUri -Headers $headers
    $matching = @($payments | Where-Object { $_.idempotencyKey -eq $key })
    Assert-Equal $matching.Count 1 'Payment records for the idempotency key'

    Write-Output 'Smoke test passed.'
    exit 0
} catch {
    Write-Error "Smoke test failed. $($_.Exception.Message)" -ErrorAction Continue
    exit 1
}
