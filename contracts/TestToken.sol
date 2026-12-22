// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

// Test-only call recorder in an isolated VM. No balances, value, or real USDC.
contract TestToken {
    address public payer;
    address public recipient;
    uint256 public total;
    bool public fail;
    mapping(address => mapping(address => uint256)) public allowance;
    function setFailure(bool value) external { fail = value; }
    function setAllowance(address owner, address spender, uint256 value) external {
        allowance[owner][spender] = value;
    }
    function transfer(address to, uint256 amount) external returns (bool) {
        payer = msg.sender;
        recipient = to;
        total += amount;
        return !fail;
    }
}
