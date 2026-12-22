// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

// Standalone interface for the Safe 1.5 module entry point. Operation 0 = CALL.
interface ISafe {
    function execTransactionFromModuleReturnData(address to, uint256 value, bytes calldata data, uint8 operation)
        external returns (bool success, bytes memory returnData);
    function getModulesPaginated(address start, uint256 size) external view returns (address[] memory, address);
    function isOwner(address owner) external view returns (bool);
}

interface IUSDC {
    function transfer(address recipient, uint256 amount) external returns (bool);
    function allowance(address owner, address spender) external view returns (uint256);
}

/// Local Safe module prototype. Unaudited. No proxy, configuration setters or arbitrary execution.
contract PayLatchModule {
    IUSDC public constant asset = IUSDC(0x036CbD53842c5426634e7929541eC2318f3dCF7e);
    uint256 public constant chainId = 84532;
    address private constant SENTINEL = address(1);

    struct Route {
        address safe;
        address agent;
        address recipient;
        uint128 perPaymentLimit;
        uint128 budgetLimit;
        uint64 expiresAt;
        string policyId;
        string resourceId;
    }
    struct Grant {
        string requestId;
        uint128 amount;
        bool used;
    }

    Route private route;
    mapping(string intentId => Grant) private grants;
    mapping(string requestId => bool) private reserved;
    uint128 private committed;
    bool private stopped;

    event Approved(string intentId, string requestId, uint128 amount);
    event Transferred(string intentId, string requestId, uint128 amount);
    event Stopped();

    constructor(Route memory r) {
        require(block.chainid == chainId && r.safe.code.length != 0, "Wrong chain or Safe");
        require(r.agent != address(0) && r.agent != r.safe && r.agent != address(this), "Invalid agent");
        require(r.recipient != address(0) && r.recipient != r.safe && r.recipient != r.agent, "Invalid recipient");
        require(r.perPaymentLimit > 0 && r.perPaymentLimit <= r.budgetLimit, "Invalid limits");
        require(block.timestamp < r.expiresAt && r.expiresAt <= block.timestamp + 30 days, "Invalid expiry");
        require(validId(r.policyId) && validId(r.resourceId), "Invalid scope");
        route = r;
    }

    function inspect(string calldata intentId) external view returns (Route memory, Grant memory, uint128, bool) {
        return (route, grants[intentId], committed, stopped);
    }

    function validId(string memory id) private pure returns (bool) {
        // Same ASCII grammar as the read adapter. Do not normalize aliases at use time.
        bytes memory raw = bytes(id);
        if (raw.length == 0 || raw.length > 128) return false;
        for (uint256 i; i < raw.length; ++i) {
            bytes1 c = raw[i];
            if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9")) continue;
            if (c != ":" && c != "." && c != "_" && c != "/" && c != "-") return false;
        }
        return true;
    }

    function checkRoute() private view {
        require(!stopped && block.chainid == chainId && block.timestamp < route.expiresAt, "Inactive route");
        ISafe safe = ISafe(route.safe);
        (address[] memory modules, address next) = safe.getModulesPaginated(SENTINEL, 2);
        require(modules.length == 1 && modules[0] == address(this) && next == SENTINEL, "Module scope");
        require(!safe.isOwner(route.agent) && asset.allowance(route.safe, route.agent) == 0, "Other authority");
    }

    // The Safe must approve the exact purchase. The agent cannot reserve, change or renew a grant.
    function approve(string calldata intentId, string calldata requestId, uint128 amount) external {
        require(msg.sender == route.safe, "Only Safe");
        checkRoute();
        require(validId(intentId) && validId(requestId), "Invalid identity");
        require(grants[intentId].amount == 0 && !reserved[requestId], "Already bound");
        require(amount > 0 && amount <= route.perPaymentLimit, "Amount");
        require(amount <= route.budgetLimit - committed, "Budget");
        committed += amount; // Hard lifetime cap. Refunds and elapsed time never replenish it.
        grants[intentId] = Grant(requestId, amount, false);
        reserved[requestId] = true;
        emit Approved(intentId, requestId, amount);
    }

    // An intent is the ONLY input. There is no user-controlled call target, calldata or native value.
    function execute(string calldata intentId) external {
        require(msg.sender == route.agent, "Only agent");
        checkRoute();
        Grant storage grant = grants[intentId];
        require(grant.amount > 0 && !grant.used, "No unused grant");
        grant.used = true;
        (bool ok, bytes memory result) = ISafe(route.safe).execTransactionFromModuleReturnData(
            address(asset), 0, abi.encodeCall(IUSDC.transfer, (route.recipient, grant.amount)), 0
        );
        require(ok && result.length == 32 && abi.decode(result, (bool)), "Transfer failed");
        emit Transferred(intentId, grant.requestId, grant.amount);
    }

    function stop() external {
        require(msg.sender == route.safe, "Only Safe");
        stopped = true;
        emit Stopped();
    }
}
