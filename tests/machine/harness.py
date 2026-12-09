"""Drive a stored qa-wallet template with the host `cartesi-machine` CLI, one input per run,
the same way the node's advancer does (fresh load, advance, store), so every test is byte-exact and
needs nothing but the emulator, the kernel, the image under .cartesi/image and Foundry's `cast`
(the same encoder the docs tell humans to use: docs/inputs.md).
"""
import glob
import json
import os
import re
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent

APP = "0x" + "ab" * 20
USER = "0x1111111111111111111111111111111111111111"
# sequencer variant: batch submitter = anvil account 9 (the devnet default written by `make seq/config-devnet.bin`)
SEQUENCER = "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720"
SEQUENCER_KEY = "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6"
# a signing user: anvil account 1
SIGNER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
SIGNER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"
MAX_WAIT_BLOCKS = 1200
TOKEN = "0xdCA18148a57e1A3891114a418aF219e7cB6e321e"
ERC20_PORTAL = "0x42a32B3bB9d7BB2C804d5a4341a202Cf7d385F35"
ETHER_PORTAL = "0xC7829a00574B87F34C57F836816EC5A860509faC"
ERC721_PORTAL = "0xD6ca09e7aE4479959b4b4798686D9AE32aa500f1"

VOUCHER_SEL = bytes.fromhex("237a816f")
NOTICE_SEL = bytes.fromhex("c258d6e5")

# The libcma advance selectors used by the tests (docs/inputs.md). `cast` derives the selectors from
# the signatures; anything else sent as an advance input is echoed back as a notice.
SIGNATURES = {
    "WithdrawEther": "WithdrawEther(uint256,bytes)",
    "WithdrawErc20": "WithdrawErc20(address,uint256,bytes)",
    "WithdrawErc721": "WithdrawErc721(address,uint256,bytes)",
    "TransferEther": "TransferEther(bytes32,uint256,bytes)",
    "TransferErc20": "TransferErc20(address,bytes32,uint256,bytes)",
}
EVM_ADVANCE = "EvmAdvance(uint256,address,address,uint256,uint256,uint256,uint256,bytes)"


# cartesi-machine 0.23: the `--cmio-advance-state` input range is input_file_index_begin/_end
# (end exclusive), and "%o" in output/rejected_output/output_proof is the *global* output index.
INDEX_BEGIN, INDEX_END = "input_file_index_begin", "input_file_index_end"


def _by_last_number(path: str) -> int:
    """Sort key: the last number in a file name (lexical order breaks at 10 outputs)."""
    return int(re.findall(r"\d+", os.path.basename(path))[-1])


def _hex(v) -> str:
    """cast argument: bytes -> 0x-hex, lists -> [a,b,...], everything else as text."""
    if isinstance(v, (bytes, bytearray)):
        return "0x" + bytes(v).hex()
    if isinstance(v, (list, tuple)):
        return "[" + ",".join(_hex(x) for x in v) + "]"
    return str(v)


def cast(*args) -> bytes:
    p = subprocess.run(["cast", *args], capture_output=True, text=True, check=True)
    return bytes.fromhex(p.stdout.strip()[2:])


def cmd(name, *args) -> bytes:
    """ABI calldata for one libcma input, exactly `cast calldata '<signature>' <args>`."""
    return cast("calldata", SIGNATURES[name], *(_hex(a) for a in args))


def notice_payload(output: bytes) -> bytes:
    """The `bytes` of a Notice(bytes) output (what an echo carries)."""
    assert output[:4] == NOTICE_SEL, output[:4].hex()
    return abi_bytes_arg(output[4:], 0)


EVM_ADVANCE_SELECTOR = bytes.fromhex("415bf363")  # keccak256("EvmAdvance(uint256,address,address,uint256,uint256,uint256,uint256,bytes)")[:4]


def evm_advance(payload: bytes, sender: str, app: str = APP, block: int = 1, index: int = 0,
                chain: int = 31337, timestamp: int = 1700000000) -> bytes:
    """The EvmAdvance(...) input the InputBox would emit (prevRandao = 0): byte-identical to
    `cast calldata 'EvmAdvance(...)' ...`, encoded here so a 2 MiB payload does not exceed the
    command-line length (test_evm_advance_matches_cast pins the equivalence)."""
    def word(v: int) -> bytes:
        return v.to_bytes(32, "big")
    def addr(a: str) -> bytes:
        return bytes.fromhex(a[2:]).rjust(32, b"\0")
    head = word(chain) + addr(app) + addr(sender) + word(block) + word(timestamp) + word(0) + word(index) + word(8 * 32)
    tail = word(len(payload)) + payload + b"\0" * ((32 - len(payload) % 32) % 32)
    return EVM_ADVANCE_SELECTOR + head + tail


def evm_advance_cast(payload: bytes, sender: str, app: str = APP, block: int = 1, index: int = 0,
                     chain: int = 31337, timestamp: int = 1700000000) -> bytes:
    """The same frame through `cast calldata` (the reference the docs show)."""
    return cast("calldata", EVM_ADVANCE, str(chain), app, sender, str(block), str(timestamp), "0",
                str(index), _hex(payload))


def packed_deposit(kind: str, *args) -> bytes:
    """Portal payloads (abi.encodePacked), see docs/inputs.md."""
    if kind == "erc20":  # token, sender, amount, execLayerData
        token, sender, amount, exec_ = (list(args) + [b""])[:4]
        return cast("abi-encode", "--packed", "(address,address,uint256,bytes)", token, sender, str(amount), _hex(exec_))
    if kind == "ether":  # sender, amount, execLayerData
        sender, amount, exec_ = (list(args) + [b""])[:3]
        return cast("abi-encode", "--packed", "(address,uint256,bytes)", sender, str(amount), _hex(exec_))
    if kind == "erc721":  # token, sender, tokenId, abi(bytes baseLayerData, bytes execLayerData)
        token, sender, token_id, base, exec_ = (list(args) + [b"", b""])[:5]
        tail = cast("abi-encode", "f(bytes,bytes)", _hex(base), _hex(exec_))
        return cast("abi-encode", "--packed", "(address,address,uint256,bytes)", token, sender, str(token_id), _hex(tail))
    raise ValueError(f"unknown deposit kind {kind}")


# ---------------------------------------------------------------- sequencer batches (SSZ)
# sequencer-core/src/batch.rs: Batch{nonce u64, frames List<Frame>}, Frame{user_ops List<WireUserOp>,
# safe_block u64, fee_price u16}, WireUserOp{nonce u32, max_fee u16, data List<u8>, signature List<u8>}.
# SSZ containers: fixed fields in place, variable ones as 4-byte offsets followed by their bytes.
# seq/guest/tests/fold.rs pins the same vector (ssz_vector_for_the_python_harness).
def _ssz_container(fixed_parts, variable_parts):
    """fixed_parts: list of bytes or None (None = a variable field at that position, in order)."""
    fixed_len = sum(len(p) if p is not None else 4 for p in fixed_parts)
    out = b""
    offset = fixed_len
    vi = 0
    for p in fixed_parts:
        if p is None:
            out += offset.to_bytes(4, "little")
            offset += len(variable_parts[vi])
            vi += 1
        else:
            out += p
    return out + b"".join(variable_parts)


def _ssz_list_of_variable(items: list) -> bytes:
    offsets = b""
    off = 4 * len(items)
    for it in items:
        offsets += off.to_bytes(4, "little")
        off += len(it)
    return offsets + b"".join(items)


def user_op(nonce: int, max_fee: int, data: bytes, signature: bytes) -> bytes:
    return _ssz_container([nonce.to_bytes(4, "little"), max_fee.to_bytes(2, "little"), None, None], [data, signature])


def frame(safe_block: int, fee_price: int = 0, user_ops=()) -> bytes:
    return _ssz_container([None, safe_block.to_bytes(8, "little"), fee_price.to_bytes(2, "little")],
                          [_ssz_list_of_variable(list(user_ops))])


def batch(nonce: int, frames) -> bytes:
    """SSZ Batch; `frames` are `frame(...)` byte strings."""
    return _ssz_container([nonce.to_bytes(8, "little"), None], [_ssz_list_of_variable(list(frames))])


def sign_user_op(private_key: str, nonce: int, max_fee: int, data: bytes, chain: int = 31337, app: str = APP) -> bytes:
    """EIP-712 signature of UserOp{uint32 nonce; uint16 max_fee; bytes data} under the sequencer's
    domain (CartesiAppSequencer/1, verifyingContract = app), produced by `cast wallet sign --data`.
    The 65 bytes (r, s, v) are what the sequencer's POST /tx and the batch envelope carry."""
    typed = {
        "types": {
            "EIP712Domain": [{"name": "name", "type": "string"}, {"name": "version", "type": "string"},
                             {"name": "chainId", "type": "uint256"}, {"name": "verifyingContract", "type": "address"}],
            "UserOp": [{"name": "nonce", "type": "uint32"}, {"name": "max_fee", "type": "uint16"},
                       {"name": "data", "type": "bytes"}],
        },
        "primaryType": "UserOp",
        "domain": {"name": "CartesiAppSequencer", "version": "1", "chainId": chain, "verifyingContract": app},
        "message": {"nonce": nonce, "max_fee": max_fee, "data": "0x" + data.hex()},
    }
    p = subprocess.run(["cast", "wallet", "sign", "--private-key", private_key, "--data", json.dumps(typed)],
                       capture_output=True, text=True, check=True)
    sig = bytes.fromhex(p.stdout.strip()[2:])
    assert len(sig) == 65, sig.hex()
    return sig


def checksum(address: str) -> str:
    """EIP-55 casing (what the sequencer's JSON carries)."""
    p = subprocess.run(["cast", "to-check-sum-address", address], capture_output=True, text=True, check=True)
    return p.stdout.strip()


def stored_hash(image) -> str:
    return subprocess.run(["cartesi-machine-stored-hash", str(image)], capture_output=True, text=True,
                          check=True).stdout.strip()


def image_config(image) -> dict:
    cfg = json.load(open(os.path.join(image, "config.json")))
    return cfg.get("config", cfg)


def image_has_range(image, label: str) -> bool:
    cfg = image_config(image)
    return any(d.get("label") == label for d in cfg.get("nvram", []) + cfg.get("flash_drive", []))


@dataclass
class Result:
    returncode: int
    stdout: str
    stderr: str
    outputs: list = field(default_factory=list)          # accepted outputs (raw bytes)
    rejected_outputs: list = field(default_factory=list)
    reports: list = field(default_factory=list)
    outputs_root: bytes | None = None
    final_hash: str | None = None

    @property
    def accepted(self):
        return self.returncode == 0 and self.outputs_root is not None

    def notices(self):
        return [o[4:] for o in self.outputs if o[:4] == NOTICE_SEL]

    def text(self):
        return self.stdout + self.stderr


def abi_bytes_arg(data: bytes, index: int = 0) -> bytes:
    """Decode a single dynamic `bytes` argument at head position `index` of an ABI tuple."""
    off = int.from_bytes(data[32 * index:32 * index + 32], "big")
    n = int.from_bytes(data[off:off + 32], "big")
    return data[off + 32:off + 32 + n]


class Machine:
    def __init__(self, image=ROOT / ".cartesi" / "image", keep=False):
        self.tmp = tempfile.mkdtemp(prefix="qa-wallet-machine-")
        self.image = os.path.join(self.tmp, "image")
        shutil.copytree(image, self.image)
        self.index = 0
        self.block = 100
        self.last_proof = None  # outputs-merkle-root proof of the previous accepted input
        self.keep = keep
        self.runs = 0

    def close(self):
        if not self.keep:
            shutil.rmtree(self.tmp, ignore_errors=True)

    def _run(self, args, timeout=600):
        cmd = ["cartesi-machine", f"--load={self.image}"] + args
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return p

    def advance(self, payload: bytes, sender=USER, commit=True, check_root=True, timeout=600,
                max_mcycle=None, block=None, raw=None):
        """One input. `block` overrides the running block number (the sequencer tests choose the
        inclusion blocks that frames cover); the next input continues after it. `raw` feeds a
        ready-made EvmAdvance input (the bytes an InputBox InputAdded event carries) instead."""
        work = os.path.join(self.tmp, f"work-{self.runs}")
        self.runs += 1
        os.makedirs(work)
        # cartesi-machine 0.23: a rejected advance under --revert-mode=none aborts the run
        # ("rollback did not restore the input boundary"). --revert-mode=stored reverts for real:
        # the run works on its own copy loaded with sharing:all, which ends holding the committed
        # state of an accepted input or, after a rejection, the state before it.
        run_image = os.path.join(work, "machine")
        shutil.copytree(self.image, run_image)
        if block is not None:
            self.block = block
        if raw is None:
            raw = evm_advance(payload, sender, app=APP, block=self.block, index=self.index)
        with open(os.path.join(work, f"input-{self.index}.bin"), "wb") as f:
            f.write(raw)
        fields = [
            f"input:{work}/input-%i.bin",
            f"output:{work}/input-%i-output-%o.bin",
            f"rejected_output:{work}/input-%i-rejected-%o.bin",
            f"report:{work}/input-%i-report-%o.bin",
            f"outputs_merkle_root:{work}/input-%i-outputs-merkle-root.bin",
            f"outputs_merkle_root_proof:{work}/outputs-merkle-root-proof.json",  # one per epoch (0.23)
            f"output_proof:{work}/output-%o-input-%i-proof.json",
            "format:json",
            f"{INDEX_BEGIN}:{self.index}",
            f"{INDEX_END}:{self.index + 1}",
            f"check_outputs_merkle_root:{'true' if check_root else 'false'}",
        ]
        if self.last_proof is not None and check_root:
            fields.append(f"last_output_proof:{self.last_proof}")
        root = f"{work}/input-{self.index}-outputs-merkle-root.bin"
        hash_file = f"{work}/final-hash.bin"
        cmd = ["cartesi-machine", f"--load={run_image},sharing:all", "--revert-mode=stored",
               f"--final-hash={hash_file}", "--cmio-advance-state=" + ",".join(fields)]
        if max_mcycle is not None:
            cmd.append(f"--max-mcycle={max_mcycle}")
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        res = Result(p.returncode, p.stdout, p.stderr)
        for f in sorted(glob.glob(f"{work}/input-{self.index}-output-*.bin"), key=_by_last_number):
            res.outputs.append(open(f, "rb").read())
        for f in sorted(glob.glob(f"{work}/input-{self.index}-rejected-*.bin"), key=_by_last_number):
            res.rejected_outputs.append(open(f, "rb").read())
        for f in sorted(glob.glob(f"{work}/input-{self.index}-report-*.bin"),
                        key=lambda x: int(x.rsplit("-", 1)[1].split(".")[0])):
            res.reports.append(open(f, "rb").read())
        if os.path.exists(root):
            res.outputs_root = open(root, "rb").read()
        if os.path.exists(hash_file):
            res.final_hash = "0x" + open(hash_file, "rb").read().hex()
        if res.accepted:
            # the machine left behind must be a rolling template whose tx buffer holds this root
            chk = subprocess.run(["cartesi-machine", f"--load={run_image}",
                                  f"--assert-rolling-template=outputs_merkle_root:{root}"],
                                 capture_output=True, text=True, timeout=timeout)
            assert chk.returncode == 0, "not a rolling template after the input:\n" + chk.stdout + chk.stderr
        elif p.returncode == 0 and "rx-rejected" in p.stdout + p.stderr:
            # a rejected input leaves no trace: the machine is the one before it, bit for bit
            assert stored_hash(run_image) == stored_hash(self.image), "rejected input was not reverted"
        # the CLI resumes the outputs Merkle tree from the proof of the last *output* of the last run
        proofs = sorted(glob.glob(f"{work}/output-*-input-{self.index}-proof.json"),
                        key=lambda x: int(os.path.basename(x).split("-")[1]))
        if commit and res.accepted:
            shutil.rmtree(self.image)
            os.rename(run_image, self.image)
            if proofs:
                self.last_proof = proofs[-1]
            self.index += 1
            self.block += 1
        else:
            shutil.rmtree(run_image, ignore_errors=True)
        return res

    def inspect(self, payload: bytes, timeout=600):
        work = os.path.join(self.tmp, f"inspect-{self.runs}")
        self.runs += 1
        os.makedirs(work)
        with open(os.path.join(work, "query.bin"), "wb") as f:
            f.write(payload)
        p = self._run(["--revert-mode=none",
                       "--cmio-inspect-state=" + f"query:{work}/query.bin,report:{work}/query-report-%o.bin"],
                      timeout=timeout)
        res = Result(p.returncode, p.stdout, p.stderr)
        for f in sorted(glob.glob(f"{work}/query-report-*.bin"),
                        key=lambda x: int(x.rsplit("-", 1)[1].split(".")[0])):
            res.reports.append(open(f, "rb").read())
        return res

    def read_range(self, label="state", image=None):
        """The stored file of a labeled range plus its config entry."""
        cfg = image_config(image or self.image)
        for d in cfg.get("nvram", []) + cfg.get("flash_drive", []):
            if d.get("label") == label:
                name = os.path.basename(d["backing_store"]["data_filename"])
                return open(os.path.join(image or self.image, name), "rb"), d
        raise FileNotFoundError(f"range {label} not found")

    def read_state_drive(self, image=None):
        return self.read_range("state", image)

    def state_bytes(self, image=None) -> bytes:
        """The comparison bytes of the application: the whole `state` range, exactly the host
        engine's dump (docs/sequencer.md)."""
        f, _ = self.read_range("state", image)
        try:
            return f.read()
        finally:
            f.close()

