From Windows PowerShell:


# Connect to k8s-dev as user "server"
ssh server@10.10.0.69
If it doesn't answer, the VM is probably off:


# Check whether k8s-dev is running
Get-VM k8s-dev

# Start it if it's Off, wait ~20 seconds, then ssh again
Start-VM k8s-dev
To leave the VM and get back to Windows:


# Close the SSH session
exit