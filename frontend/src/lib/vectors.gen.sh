#!/usr/bin/env bash
# Regenerates vectors.json with Foundry's cast, the tool the repository's own tests build inputs
# with (tests/machine/harness.py, tests/host/mock_e2e.sh). The unit tests compare the page's
# encoders and its EIP-712 signature against this file byte for byte.
set -euo pipefail
cd "$(dirname "$0")"
T=0xdCA18148a57e1A3891114a418aF219e7cB6e321e
B=0x0000000000000000000000003C44CdDdB6a900fa2b585dd299e03d12FA4293BC
V=0xcc00000000000000000000000000000000000000000000000000000000000000
APP=0x40608de36d86177a8190560c363f0Cc3C411ea00
PK=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d   # anvil account 1, public test key
TYPED=$(jq -nc --arg app "$APP" '{
  types: {EIP712Domain: [{name:"name",type:"string"},{name:"version",type:"string"},{name:"chainId",type:"uint256"},{name:"verifyingContract",type:"address"}],
          UserOp: [{name:"nonce",type:"uint32"},{name:"max_fee",type:"uint16"},{name:"data",type:"bytes"}]},
  primaryType: "UserOp",
  domain: {name:"CartesiAppSequencer", version:"1", chainId:31337, verifyingContract:$app},
  message: {nonce:7, max_fee:1409, data:"0x42"}}')
jq -n \
  --arg token "$T" --arg to "$B" --arg virtual "$V" --arg app "$APP" --arg pk "$PK" \
  --arg withdrawEther "$(cast calldata 'WithdrawEther(uint256,bytes)' 5 0x)" \
  --arg withdrawErc20 "$(cast calldata 'WithdrawErc20(address,uint256,bytes)' $T 50000 0x)" \
  --arg withdrawErc721 "$(cast calldata 'WithdrawErc721(address,uint256,bytes)' $T 7 0x)" \
  --arg withdrawErc1155 "$(cast calldata 'WithdrawErc1155Single(address,uint256,uint256,bytes)' $T 3 12 0x)" \
  --arg withdrawBatch "$(cast calldata 'WithdrawErc1155Batch(address,uint256[],uint256[],bytes)' $T '[3,5]' '[2,1]' 0x)" \
  --arg transferEther "$(cast calldata 'TransferEther(bytes32,uint256,bytes)' $V 1000000000000000000 0x)" \
  --arg transferErc20 "$(cast calldata 'TransferErc20(address,bytes32,uint256,bytes)' $T $B 100000 0x)" \
  --arg transferErc721 "$(cast calldata 'TransferErc721(address,bytes32,uint256,bytes)' $T $B 7 0x)" \
  --arg transferErc1155 "$(cast calldata 'TransferErc1155Single(address,bytes32,uint256,uint256,bytes)' $T $B 3 12 0x)" \
  --arg transferBatch "$(cast calldata 'TransferErc1155Batch(address,bytes32,uint256[],uint256[],bytes)' $T $B '[3,5]' '[2,1]' 0x)" \
  --arg signature "$(cast wallet sign --private-key $PK --data "$TYPED")" \
  '{token:$token, to:$to, virtual:$virtual, app:$app, privateKey:$pk,
    calldata: {withdrawEther:$withdrawEther, withdrawErc20:$withdrawErc20, withdrawErc721:$withdrawErc721,
               withdrawErc1155:$withdrawErc1155, withdrawBatch:$withdrawBatch, transferEther:$transferEther,
               transferErc20:$transferErc20, transferErc721:$transferErc721, transferErc1155:$transferErc1155,
               transferBatch:$transferBatch},
    userOp: {nonce:7, max_fee:1409, data:"0x42", signature:$signature}}' > vectors.json
